package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

var (
	shell32          = systemLibrary("shell32.dll")
	ole32            = systemLibrary("ole32.dll")
	shlwapi          = systemLibrary("shlwapi.dll")
	enumHandlers     = shell32.NewProc("SHAssocEnumHandlers")
	createShellItem  = shell32.NewProc("SHCreateItemFromParsingName")
	openWithDialog   = shell32.NewProc("SHOpenWithDialog")
	assocQueryString = shlwapi.NewProc("AssocQueryStringW")
	coInitialize     = ole32.NewProc("CoInitializeEx")
	coUninitialize   = ole32.NewProc("CoUninitialize")
	coTaskMemFree    = ole32.NewProc("CoTaskMemFree")
)

type guid struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

var (
	iidShellItem   = guid{0x43826d1e, 0xe718, 0x42ee, [8]byte{0xbc, 0x55, 0xa1, 0xe2, 0x61, 0xc3, 0x7b, 0xfe}}
	iidDataObject  = guid{0x0000010e, 0, 0, [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	bhidDataObject = guid{0xb8c0bd9f, 0xed24, 0x455c, [8]byte{0x83, 0xe6, 0xd5, 0x39, 0x0c, 0x4f, 0xe8, 0xc4}}
)

const (
	releaseSlot   = 2
	nextSlot      = 3
	getNameSlot   = 3
	bindSlot      = 3
	getUINameSlot = 4
	invokeSlot    = 8
	assocExe      = 2
	assocName     = 4
	assocProgID   = 20
	openWithFlags = 0x04 | 0x20
)

type comObject struct{ vtable *[12]uintptr }

//go:uintptrescapes
func (object *comObject) call(slot int, args ...uintptr) uintptr {
	result, _, _ := syscall.SyscallN(object.vtable[slot], append([]uintptr{uintptr(unsafe.Pointer(object))}, args...)...)
	return result
}

func (object *comObject) release() { object.call(releaseSlot) }

func (object *comObject) text(slot int) string {
	var pointer *uint16
	result := object.call(slot, uintptr(unsafe.Pointer(&pointer)))
	if pointer == nil {
		return ""
	}
	defer coTaskMemFree.Call(uintptr(unsafe.Pointer(pointer)))
	if failed(result) {
		return ""
	}
	length := 0
	for *(*uint16)(unsafe.Add(unsafe.Pointer(pointer), length*2)) != 0 {
		length++
	}
	return syscall.UTF16ToString(unsafe.Slice(pointer, length))
}

func systemLibrary(name string) *syscall.LazyDLL {
	return syscall.NewLazyDLL(filepath.Join(os.Getenv("SystemRoot"), "System32", name))
}

func failed(result uintptr) bool { return int32(result) < 0 }

func check(operation string, result uintptr) error {
	if failed(result) {
		return fmt.Errorf("%s: HRESULT 0x%08x", operation, uint32(result))
	}
	return nil
}

func handlers(extension *uint16, visit func(*comObject) bool) error {
	var enumerator *comObject
	result, _, _ := enumHandlers.Call(uintptr(unsafe.Pointer(extension)), 0, uintptr(unsafe.Pointer(&enumerator)))
	if err := check("SHAssocEnumHandlers", result); err != nil || enumerator == nil {
		return err
	}
	defer enumerator.release()
	for {
		var handler *comObject
		var count uint32
		result = enumerator.call(nextSlot, 1, uintptr(unsafe.Pointer(&handler)), uintptr(unsafe.Pointer(&count)))
		if result != 0 || handler == nil {
			return check("IEnumAssocHandlers.Next", result)
		}
		stop := visit(handler)
		handler.release()
		if stop {
			return nil
		}
	}
}

func association(extension *uint16, field uintptr) string {
	buffer := make([]uint16, 32768)
	length := uint32(len(buffer))
	result, _, _ := assocQueryString.Call(0, field, uintptr(unsafe.Pointer(extension)), 0,
		uintptr(unsafe.Pointer(&buffer[0])), uintptr(unsafe.Pointer(&length)))
	if result != 0 {
		return ""
	}
	return syscall.UTF16ToString(buffer)
}

type application struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	IconPath  string `json:"iconPath"`
	Preferred bool   `json:"preferred"`
}

func list(extension *uint16) error {
	defaultExe := association(extension, assocExe)
	defaultProgID := association(extension, assocProgID)
	defaultName := association(extension, assocName)
	apps := make([]application, 0)
	seen := make(map[string]bool)
	err := handlers(extension, func(handler *comObject) bool {
		key, name := handler.text(getNameSlot), handler.text(getUINameSlot)
		folded := strings.ToLower(key)
		if key == "" || name == "" || seen[folded] {
			return false
		}
		seen[folded] = true
		preferred := strings.EqualFold(key, defaultExe) || strings.EqualFold(key, defaultProgID)
		iconPath := ""
		if filepath.IsAbs(key) && strings.EqualFold(filepath.Ext(key), ".exe") {
			iconPath = key
		} else if preferred {
			iconPath = defaultExe
		}
		apps = append(apps, application{key, name, iconPath, preferred})
		return false
	})
	if err != nil && defaultName == "" && defaultExe == "" {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(struct {
		Apps        []application `json:"apps"`
		DefaultName string        `json:"defaultName"`
		DefaultPath string        `json:"defaultPath"`
	}{apps, defaultName, defaultExe})
}

func invoke(file *uint16, handler *comObject) error {
	var item *comObject
	result, _, _ := createShellItem.Call(uintptr(unsafe.Pointer(file)), 0,
		uintptr(unsafe.Pointer(&iidShellItem)), uintptr(unsafe.Pointer(&item)))
	if err := check("SHCreateItemFromParsingName", result); err != nil {
		return err
	}
	defer item.release()
	var data *comObject
	result = item.call(bindSlot, 0, uintptr(unsafe.Pointer(&bhidDataObject)),
		uintptr(unsafe.Pointer(&iidDataObject)), uintptr(unsafe.Pointer(&data)))
	if err := check("IShellItem.BindToHandler", result); err != nil {
		return err
	}
	defer data.release()
	return check("IAssocHandler.Invoke", handler.call(invokeSlot, uintptr(unsafe.Pointer(data))))
}

func open(path string, file *uint16, key string) error {
	extension, err := syscall.UTF16PtrFromString(filepath.Ext(path))
	if err != nil {
		return err
	}
	launchError := fmt.Errorf("application is no longer registered")
	if err := handlers(extension, func(handler *comObject) bool {
		if !strings.EqualFold(handler.text(getNameSlot), key) {
			return false
		}
		launchError = invoke(file, handler)
		return true
	}); err != nil {
		return err
	}
	return launchError
}

func choose(file *uint16, owner uintptr) error {
	info := struct {
		File  *uint16
		Class *uint16
		Flags uint32
	}{File: file, Flags: openWithFlags}
	result, _, _ := openWithDialog.Call(owner, uintptr(unsafe.Pointer(&info)))
	if result == 1 || uint32(result) == 0x800704c7 {
		fmt.Print("cancelled")
		return nil
	}
	return check("SHOpenWithDialog", result)
}

func run(args []string) error {
	if len(args) < 2 {
		return fmt.Errorf("missing file type or path")
	}
	target, err := syscall.UTF16PtrFromString(args[1])
	if err != nil {
		return err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	result, _, _ := coInitialize.Call(0, 2)
	if err := check("CoInitializeEx", result); err != nil {
		return err
	}
	defer coUninitialize.Call()
	switch args[0] {
	case "list":
		return list(target)
	case "open":
		if len(args) == 3 {
			return open(args[1], target, args[2])
		}
	case "choose":
		if len(args) == 3 {
			owner, err := strconv.ParseUint(args[2], 10, strconv.IntSize)
			if err != nil {
				return err
			}
			return choose(target, uintptr(owner))
		}
	}
	return fmt.Errorf("invalid operation")
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
