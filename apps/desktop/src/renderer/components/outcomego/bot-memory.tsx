import type { BotMemoryCreateInput, BotMemoryEntry, BotView } from "@outcomego/contracts";
import { Brain, ChevronLeft, ChevronRight, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../../client/outcomego-api";
import {
  acknowledgeMemoryChanges,
  hasUnseenMemoryChange,
  subscribeMemoryChanges,
  subscribeMemoryRefresh,
} from "../../lib/memory-events";
import { useI18n } from "../../lib/i18n";
import { createMemoryView, isValidMemoryContent, type MemoryViewState } from "../../lib/memory-view";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { LoadingOrb } from "../ui/loading-orb";
import { Textarea } from "../ui/textarea";
import { MemoryCurationCard } from "./memory-curation-card";
import { MemorySnapshotHistory } from "./memory-snapshot-detail";

const memoryOriginLabel = (origin: BotMemoryEntry["origin"]) => ({
  tool: "Bot",
  extract: "Background extraction",
  template: "Template",
  owner: "Memory owner",
  curation: "Daily curation",
})[origin ?? "tool"];

export function BotMemoryPanel({ bot }: { bot: Pick<BotView, "id" | "name"> }) {
  const { t } = useI18n();
  const [state, setState] = useState<MemoryViewState>({
    data: null,
    loading: true,
    error: null,
    pending: null,
  });
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<BotMemoryEntry | "all" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ original?: BotMemoryEntry; draft: BotMemoryCreateInput } | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [tab, setTab] = useState<"memories" | "history">("memories");
  const controller = useRef<ReturnType<typeof createMemoryView> | null>(null);
  useEffect(() => {
    let previousIds: Set<string> | null = null;
    setSelected(null);
    setNewIds(new Set());
    const view = createMemoryView({
      load: () => api.botMemories(bot.id),
      remove: (id) => (id ? api.deleteBotMemory(bot.id, id) : api.clearBotMemories(bot.id)),
      create: (input) => api.createBotMemory(bot.id, input),
      update: (id, input) => api.updateBotMemory(bot.id, id, input),
      restore: (id) => api.restoreBotMemorySnapshot(bot.id, id),
      change: (next) => {
        setState(next);
        if (!next.data || next.loading) return;
        const ids = new Set(next.data.memories.map((memory) => memory.id));
        if (previousIds) {
          const added = [...ids].filter((id) => !previousIds!.has(id));
          setNewIds((current) => new Set([...current, ...added].filter((id) => ids.has(id))));
        }
        previousIds = ids;
      },
    });
    controller.current = view;
    void view.refresh();
    // The main event stream reconnects with a fresh read. Only this open view subscribes.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeMemoryRefresh((id) => {
      if (id !== null && id !== bot.id) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void view.refresh(), 50);
    });
    const focus = () => void view.refresh();
    window.addEventListener("focus", focus);
    return () => {
      view.stop();
      controller.current = null;
      if (timer) clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("focus", focus);
    };
  }, [bot.id]);
  const filtered =
    state.data?.memories.filter((memory) =>
      memory.content.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim())
    ) ?? [];
  const confirm = async () => {
    if (!target) return;
    if (await controller.current?.remove(target === "all" ? undefined : target.id)) {
      setSelected(null);
      setTarget(null);
    }
  };
  const entry = state.data?.memories.find((memory) => memory.id === selected);
  const original = editor?.original;
  const current = original && state.data?.memories.find((memory) => memory.id === original.id);
  const conflict = Boolean(original && (!current || current.content !== original.content || current.kind !== original.kind));
  const openEditor = (memory?: BotMemoryEntry) => {
    setDuplicate(false);
    setEditor({ original: memory, draft: { content: memory?.content ?? "", kind: memory?.kind ?? "profile", reason: "" } });
  };
  const saveEditor = async () => {
    if (!editor || conflict || !isValidMemoryContent(editor.draft.content)) return;
    const trimmedReason = editor.draft.reason?.trim();
    if (trimmedReason && trimmedReason.length > 200) return;
    const payload: BotMemoryCreateInput = {
      content: editor.draft.content,
      kind: editor.draft.kind,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
    const result = editor.original
      ? await controller.current?.update(editor.original.id, payload)
      : await controller.current?.create(payload);
    if (!result) return;
    if (!editor.original && result.saved === false) {
      setDuplicate(true);
      return;
    }
    setSelected(result.savedId ?? editor.original?.id ?? null);
    setEditor(null);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div role="tablist" className="flex gap-1 rounded-lg bg-subtle p-1">
        <Button role="tab" aria-selected={tab === "memories"} variant={tab === "memories" ? "secondary" : "ghost"} className="flex-1" size="sm" disabled={Boolean(state.pending)} onClick={() => setTab("memories")}>{t("Memories")}</Button>
        <Button role="tab" aria-selected={tab === "history"} variant={tab === "history" ? "secondary" : "ghost"} className="flex-1" size="sm" disabled={Boolean(state.pending)} onClick={() => setTab("history")}>{t("Change history")}</Button>
      </div>
      {tab === "history" ? <MemorySnapshotHistory botId={bot.id} current={state.data} pending={Boolean(state.pending)} restore={async (id) => {
        const result = await controller.current?.restore(id);
        if (result) setSelected(null);
        return Boolean(result);
      }} /> : <>
      {entry ? (
        <>
          <button
            type="button"
            onClick={() => setSelected(null)}
            className="flex min-h-8 items-center gap-1.5 self-start rounded-lg pr-2 text-[13px] text-foreground-secondary hover:bg-subtle"
          >
            <ChevronLeft className="size-4" />
            {t("All memories")}
          </button>
          <div className="bot-scrollbar min-h-0 flex-1 overflow-y-auto">
            <div className="mb-1.5 px-2 text-[12px] text-foreground-secondary">{t("Content")}</div>
            <p className="whitespace-pre-wrap break-words rounded-xl bg-subtle p-3 text-[14px] leading-5">
              {entry.content}
            </p>
            <p className="mt-2 px-2 text-[12px] text-foreground-secondary">
              {entry.kind === "profile" ? t("Profile") : t("Journal")} ·{" "}
              {new Date(entry.createdAt).toISOString().slice(0, 10)} · {t(entry.origin ? memoryOriginLabel(entry.origin) : "Unknown")}
            </p>
            <Button variant="ghost" disabled={Boolean(state.pending)} onClick={() => openEditor(entry)}>
              {t("Edit memory")}
            </Button>
            <button
              type="button"
              disabled={Boolean(state.pending)}
              onClick={() => setTarget(entry)}
              className="mt-4 flex items-center gap-2 rounded-lg px-2 py-2 text-[13px] text-destructive hover:bg-subtle"
            >
              <Trash2 className="size-3.5" />
              {t("Delete memory")}
            </button>
          </div>
        </>
      ) : (
        <>
          <MemoryCurationCard botId={bot.id} />
          <div className="flex items-center gap-2">
            <div className="flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field px-2.5 focus-within:ring-1 focus-within:ring-ring">
              <Search aria-hidden="true" className="size-3.5 shrink-0 text-foreground-secondary" />
              <input
                aria-label={t("Search memories")}
                placeholder={t("Search saved memories")}
                value={query}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <Button variant="ghost" size="icon" className="size-7" aria-label={t("Add memory")} disabled={Boolean(state.pending)} onClick={() => openEditor()}>
              <Plus className="size-4" />
            </Button>
            <Button
              aria-label={t("Refresh memories")}
              variant="ghost"
              size="icon"
              className="size-7 rounded-lg text-foreground-secondary"
              disabled={Boolean(state.pending)}
              onClick={() => void controller.current?.refresh()}
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
          {state.loading ? (
            <div role="status" className="grid flex-1 place-items-center py-12">
              <LoadingOrb label={t("Loading memories")} size={16} />
            </div>
          ) : (
            <div className="bot-scrollbar min-h-0 flex-1 overflow-y-auto">
              {filtered.length ? (
                <ul className="divide-y divide-foreground/10 rounded-xl bg-subtle px-3">
                  {filtered.map((memory) => (
                    <li key={memory.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelected(memory.id);
                          setNewIds((current) => {
                            const next = new Set(current);
                            next.delete(memory.id);
                            return next;
                          });
                        }}
                        className="flex min-h-[54px] min-w-0 flex-1 items-center gap-2 py-2 text-left outline-none hover:text-foreground-secondary focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] leading-[18px]">
                            {memory.content}
                          </span>
                          <span className="mt-0.5 block text-[11px] leading-4 text-foreground-secondary">
                            {memory.kind === "profile" ? t("Profile") : t("Journal")} ·{" "}
                            {new Date(memory.createdAt).toISOString().slice(0, 10)} · {t(memory.origin ? memoryOriginLabel(memory.origin) : "Unknown")}
                          </span>
                        </span>
                        {newIds.has(memory.id) && (
                          <span className="rounded-full bg-[#e5f0ff] px-1.5 py-0.5 text-[10px] text-[#3062bf] dark:bg-[#1a2e55] dark:text-[#88b5ff]">
                            {t("New")}
                          </span>
                        )}
                        <ChevronRight className="size-3.5 shrink-0 text-foreground-tertiary" />
                      </button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 text-foreground-secondary opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
                        aria-label={t("Delete memory: {content}", { content: memory.content })}
                        disabled={Boolean(state.pending)}
                        onClick={() => setTarget(memory)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-2 py-10 text-center text-[13px] text-foreground-secondary">
                  {state.data?.total
                    ? t("No matching memories.")
                    : state.error
                      ? t("Memories are unavailable.")
                      : t("No saved memories yet.")}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {selected && !entry && state.data && (
        <p role="status" className="text-[12px] text-foreground-secondary">
          {t("The selected memory was replaced or removed.")}
        </p>
      )}
      </>}
      {state.error && (
        <p role="alert" className="text-[12px] text-destructive">
          {state.error}
        </p>
      )}
      {tab === "memories" && <div className="flex shrink-0 items-center justify-between gap-3 border-t pt-3">
        <p aria-live="polite" className="text-[12px] text-foreground-secondary">
          {state.data
            ? state.data.total === 1
              ? t("1 saved memory")
              : t("{count} saved memories", { count: state.data.total })
            : ""}
          {newIds.size > 0 && (
            <span className="ml-1">· {t("{count} new", { count: newIds.size })}</span>
          )}
        </p>
        <Button
          variant="ghost"
          className="h-7 rounded-lg px-2 text-[12px] font-normal text-foreground-secondary"
          disabled={!state.data?.total || Boolean(state.pending)}
          onClick={() => setTarget("all")}
        >
          {t("Clear memories")}
        </Button>
      </div>}
      {tab === "memories" && state.data && state.data.total > state.data.limit && (
        <p className="text-[12px] text-foreground-secondary">
          {t(
            "Showing the first {limit} memories. Search filters these entries; clear removes all {total} saved memories.",
            { limit: state.data.limit, total: state.data.total }
          )}
        </p>
      )}
      <AlertDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !state.pending) setTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {target === "all"
                ? t("Clear {name}’s memories?", { name: bot.name })
                : t("Delete this memory?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {target === "all"
                ? t(
                    "This permanently deletes this bot’s memories and their change history. Earlier messages and pending learning remain, so facts may be learned again. Shared user memories stay. This cannot be undone."
                  )
                : t(
                    "This permanently deletes the saved fact and its content from change history. Earlier messages and other memories may still mention it. This cannot be undone."
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {target && target !== "all" && (
            <p className="max-h-48 overflow-y-auto break-words rounded-md bg-muted p-3 text-sm">
              {target.content}
            </p>
          )}
          {state.error && (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(state.pending)}>{t("Cancel")}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={Boolean(state.pending)}
              onClick={() => void confirm()}
            >
              {state.pending
                ? t("Deleting…")
                : target === "all"
                  ? t("Clear all memories")
                  : t("Delete memory")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={editor !== null} onOpenChange={(open) => { if (!open && !state.pending) setEditor(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(editor?.original ? "Edit memory" : "Add memory")}</DialogTitle>
            <DialogDescription>{t("Save a fact for this bot to remember.")}</DialogDescription>
          </DialogHeader>
          {editor && (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm">
                {t("Content")}
                <Textarea value={editor.draft.content} disabled={Boolean(state.pending)} onChange={(event) => {
                  setDuplicate(false);
                  setEditor({ ...editor, draft: { ...editor.draft, content: event.target.value } });
                }} />
              </label>
              <span className={editor.draft.content.length > 500 ? "text-xs text-destructive" : "text-xs text-foreground-secondary"}>
                {editor.draft.content.length}/500
              </span>
              <label className="flex flex-col gap-1 text-sm">
                {t("Memory type")}
                <select className="rounded-md border bg-background p-2" value={editor.draft.kind} disabled={Boolean(state.pending)} onChange={(event) => {
                  setDuplicate(false);
                  setEditor({ ...editor, draft: { ...editor.draft, kind: event.target.value === "log" ? "log" : "profile" } });
                }}>
                  <option value="profile">{t("Profile")}</option>
                  <option value="log">{t("Journal")}</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t("Reason (optional)")}
                <input
                  type="text"
                  maxLength={200}
                  value={editor.draft.reason ?? ""}
                  disabled={Boolean(state.pending)}
                  placeholder={t("Explain why this memory is added or updated")}
                  className="rounded-md border bg-background px-2.5 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onChange={(event) => {
                    setEditor({ ...editor, draft: { ...editor.draft, reason: event.target.value } });
                  }}
                />
              </label>
              {(conflict || duplicate || state.error) && <p role="alert" className="text-sm text-destructive">{conflict ? t("This memory changed. Refresh and review the latest memory before saving again.") : duplicate ? t("This memory already exists.") : state.error}</p>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={Boolean(state.pending)} onClick={() => setEditor(null)}>{t("Cancel")}</Button>
                <Button disabled={Boolean(state.pending) || conflict || !isValidMemoryContent(editor.draft.content) || (editor.draft.reason?.trim().length ?? 0) > 200} onClick={() => void saveEditor()}>{t("Save")}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function BotMemoryButton({ bot, active, iconOnly = false }: { bot: BotView; active: boolean; iconOnly?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const updated = useSyncExternalStore(
    subscribeMemoryChanges,
    () => hasUnseenMemoryChange(bot.id),
    () => false
  );
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  useEffect(() => {
    if (open) acknowledgeMemoryChanges(bot.id);
  }, [bot.id, open, updated]);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) acknowledgeMemoryChanges(bot.id);
  };
  return (
    <>
      <Button
        aria-label={t("Memories")}
        title={iconOnly ? t("Memories") : undefined}
        className={iconOnly
          ? "relative rounded-full text-foreground-tertiary"
          : "h-9 w-full shrink-0 justify-start gap-2 rounded-[9px] px-2 text-[13px] font-normal text-foreground-secondary hover:text-foreground"}
        variant="ghost"
        size={iconOnly ? "icon-sm" : "default"}
        disabled={bot.status !== "active"}
        onClick={() => changeOpen(true)}
      >
        <Brain className="size-4" strokeWidth={1.7} />
        {!iconOnly && <span className="flex-1 text-left">{t("Memories")}</span>}
        {updated && (
          <span
            role="status"
            aria-label={t("Memories updated")}
            className={`${iconOnly ? "absolute right-0.5 top-0.5 " : ""}size-1.5 rounded-full bg-[#3062bf] dark:bg-[#88b5ff]`}
          />
        )}
        {!iconOnly && <ChevronRight className="size-3.5" />}
      </Button>
      <Dialog open={open && active} onOpenChange={changeOpen}>
        <DialogContent className="flex h-[min(640px,calc(100dvh-40px))] w-[min(680px,calc(100vw-32px))] max-w-none flex-col gap-4 rounded-[14px] p-4 pt-0">
          <DialogHeader className="-mx-4 shrink-0 border-b px-5 py-4 pr-12">
            <DialogTitle className="truncate text-[14px] font-medium leading-5">
              {t("{name}’s memories", { name: bot.name })}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t(
                "Saved facts used across this bot’s chats. New memories appear here as the bot learns."
              )}
            </DialogDescription>
          </DialogHeader>
          {open && active && <BotMemoryPanel key={bot.id} bot={bot} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
