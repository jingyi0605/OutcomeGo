import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import {
  formatTodoDateTime,
  resolveTodoDatePreset,
} from "../src/renderer/components/outcomego/outcomes/todo-datetime-picker";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | undefined;
let host: HTMLElement;

// Sunday Dec 6, 2026 at 14:30 local time
const sundayNow = new Date(2026, 11, 6, 14, 30, 0, 0);

beforeAll(async () => {
  setSystemTime(sundayNow);
  for (const key of ["window", "document", "HTMLElement", "HTMLSelectElement", "Event", "IS_REACT_ACT_ENVIRONMENT", "localStorage", "navigator"]) {
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const storage = new Map<string, string>([["outcomego.locale", "zh-CN"]]);
  Object.defineProperty(dom.window, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
  });
  Object.defineProperty(dom.window, "navigator", { configurable: true, value: { language: "zh-CN" } });
  Object.defineProperty(dom.window, "location", { configurable: true, value: { href: "http://127.0.0.1:5173/" } });
  Object.assign(dom.document, { oninput: null, visibilityState: "visible" });
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
});

afterAll(() => {
  setSystemTime();
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe("resolveTodoDatePreset", () => {
  test("resolves tomorrow, day_after_tomorrow, weekend, next_week, and next_month on a weekday", () => {
    const wed = new Date(2026, 11, 9, 10, 0, 0, 0); // Wed Dec 9, 2026
    expect(resolveTodoDatePreset("tomorrow", wed, 9)).toBe("2026-12-10T09:00");
    expect(resolveTodoDatePreset("day_after_tomorrow", wed, 9)).toBe("2026-12-11T09:00");
    expect(resolveTodoDatePreset("weekend", wed, 9)).toBe("2026-12-12T09:00"); // Saturday
    expect(resolveTodoDatePreset("next_week", wed, 9)).toBe("2026-12-14T09:00"); // Next Monday
    expect(resolveTodoDatePreset("next_month", wed, 9)).toBe("2027-01-01T09:00"); // Next month 1st (rolls year)
  });

  test("resolves weekend and next_week cleanly on Sunday afternoon", () => {
    expect(resolveTodoDatePreset("tomorrow", sundayNow, 9)).toBe("2026-12-07T09:00");
    expect(resolveTodoDatePreset("day_after_tomorrow", sundayNow, 9)).toBe("2026-12-08T09:00");
    expect(resolveTodoDatePreset("weekend", sundayNow, 9)).toBe("2026-12-12T09:00"); // Next Saturday
    expect(resolveTodoDatePreset("next_week", sundayNow, 9)).toBe("2026-12-07T09:00"); // Monday tomorrow
    expect(resolveTodoDatePreset("next_month", sundayNow, 18)).toBe("2027-01-01T18:00");
  });
});

describe("formatTodoDateTime", () => {
  test("formats dates in Chinese 24-hour style for zh-CN and ISO-like 24-hour style for en-US", () => {
    const localSample = "2026-12-07T18:05";
    expect(formatTodoDateTime(localSample, "zh-CN", { now: sundayNow })).toBe("2026年12月07日 18:05");
    expect(formatTodoDateTime(localSample, "zh-CN", { compact: true, now: sundayNow })).toBe("12月07日 18:05");
    expect(formatTodoDateTime(localSample, "zh-CN", { dateOnly: true, now: sundayNow })).toBe("12月07日");
    expect(formatTodoDateTime(localSample, "zh-CN", { timeOnly: true, now: sundayNow })).toBe("18:05");
    expect(formatTodoDateTime("2027-01-01T09:00", "zh-CN", { compact: true, now: sundayNow })).toBe("2027年01月01日 09:00");
    expect(formatTodoDateTime(localSample, "en-US", { now: sundayNow })).toBe("2026-12-07 18:05");
    expect(formatTodoDateTime(localSample, "en-US", { timeOnly: true, now: sundayNow })).toBe("18:05");
  });
});

describe("TodoDateTimePicker component", () => {
  test("prefills current year and month in Chinese format so changing only day and hour sets a valid datetime", async () => {
    const { I18nProvider } = await import("../src/renderer/lib/i18n");
    const { TodoDateTimePicker } = await import("../src/renderer/components/outcomego/outcomes/todo-datetime-picker");
    const changes: string[] = [];

    host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);

    const mountPicker = async (value: string) => {
      await act(async () => {
        root!.render(
          createElement(
            I18nProvider,
            null,
            createElement(TodoDateTimePicker, {
              label: "截止日期",
              value,
              onChange: (next) => changes.push(next),
              defaultHour: 18,
            }),
          ),
        );
      });
    };

    await mountPicker("");

    // Renders all 5 Chinese preset chips
    const presetLabels = [...host.querySelectorAll<HTMLButtonElement>(".outcome-dt-preset")].map((b) => b.textContent);
    expect(presetLabels).toEqual(["明天", "后天", "周末", "下周", "下个月"]);

    // Year and Month are prefilled to 2026 / 12
    const selects = [...host.querySelectorAll<HTMLSelectElement>("select")];
    expect(selects.map((s) => s.value)).toEqual(["2026", "12", "6", "18", "0"]);

    const pickOption = async (select: HTMLSelectElement, val: string) => {
      await act(async () => {
        for (const opt of select.querySelectorAll("option")) {
          if (opt.value === val) opt.setAttribute("selected", "");
          else opt.removeAttribute("selected");
        }
        select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
      });
    };

    // Change only Day -> uses prefilled 2026-12 and defaultHour 18:00
    await pickOption(selects[2]!, "15");
    expect(changes.at(-1)).toBe("2026-12-15T18:00");

    // Re-render with selected value and verify Chinese preview + hour change
    await mountPicker("2026-12-15T18:00");
    expect(host.querySelector(".outcome-dt-preview")?.textContent).toBe("2026年12月15日 18:00");

    await pickOption(host.querySelectorAll<HTMLSelectElement>("select")[3]!, "14");
    expect(changes.at(-1)).toBe("2026-12-15T14:00");

    // Clicking "下个月" preset sets next month 1st at defaultHour
    const nextMonthBtn = host.querySelector<HTMLButtonElement>('button[data-preset="next_month"]')!;
    await act(async () => {
      nextMonthBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    });
    expect(changes.at(-1)).toBe("2027-01-01T18:00");
  });
});
