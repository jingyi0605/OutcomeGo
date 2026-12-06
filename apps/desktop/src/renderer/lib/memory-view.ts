import type { BotMemoryCreateInput, BotMemoryList, BotMemoryUpdateInput } from "@outcomego/contracts";
import { translateCurrent } from "./i18n-catalog";

export interface MemoryViewState {
  data: BotMemoryList | null;
  error: string | null;
  loading: boolean;
  pending: string | null;
}

export const isValidMemoryContent = (content: string) => Boolean(content.trim()) && content.length <= 500;

/** Serialize refreshes and reject any read that started before a mutation. */
export function createMemoryView(options: {
  load: () => Promise<BotMemoryList>;
  remove: (id?: string) => Promise<BotMemoryList>;
  create?: (input: BotMemoryCreateInput) => Promise<BotMemoryList>;
  update?: (id: string, input: BotMemoryUpdateInput) => Promise<BotMemoryList>;
  restore?: (id: string) => Promise<BotMemoryList>;
  change: (state: MemoryViewState) => void;
}) {
  let state: MemoryViewState = { data: null, error: null, loading: true, pending: null };
  let stopped = false;
  let reading = false;
  let dirty = false;
  let generation = 0;
  let mutationError = false;
  const change = (patch: Partial<MemoryViewState>) => {
    state = { ...state, ...patch };
    if (!stopped) options.change(state);
  };
  const refresh = async () => {
    if (stopped) return;
    if (reading || state.pending) {
      dirty = true;
      return;
    }
    reading = true;
    dirty = false;
    const requestGeneration = generation;
    try {
      const data = await options.load();
      if (!stopped && requestGeneration === generation)
        change({ data, error: mutationError ? state.error : null, loading: false });
    } catch {
      if (!stopped && requestGeneration === generation)
        change({ error: translateCurrent("Could not load memories. Try again."), loading: false });
    } finally {
      reading = false;
      if (dirty && !state.pending && !stopped) void refresh();
    }
  };
  const mutate = async (pending: string, action: () => Promise<BotMemoryList>, failure: string) => {
      if (stopped || state.pending) return null;
      generation++;
      mutationError = false;
      change({ pending, error: null });
      try {
        const data = await action();
        if (stopped) return null;
        change({ data, loading: false });
        return data;
      } catch (error) {
        mutationError = true;
        change({
          error: error && typeof error === "object" && "status" in error && error.status === 409
            ? translateCurrent("This memory changed. Refresh and review the latest memory before saving again.")
            : failure,
        });
        return null;
      } finally {
        change({ pending: null });
        if (!stopped) void refresh();
      }
  };
  return {
    refresh,
    async remove(id?: string) {
      return Boolean(await mutate(id ?? "clear", () => options.remove(id), translateCurrent("Could not delete memories. Check your connection and try again.")));
    },
    create(input: BotMemoryCreateInput) {
      return options.create && isValidMemoryContent(input.content)
        ? mutate("create", () => options.create!(input), translateCurrent("Could not save memory. Check your connection and try again."))
        : Promise.resolve(null);
    },
    update(id: string, input: BotMemoryUpdateInput) {
      return options.update && (input.content === undefined || isValidMemoryContent(input.content))
        ? mutate(id, () => options.update!(id, input), translateCurrent("Could not save memory. Check your connection and try again."))
        : Promise.resolve(null);
    },
    restore(id: string) {
      return options.restore
        ? mutate(id, () => options.restore!(id), translateCurrent("Could not restore memory snapshot. Try again."))
        : Promise.resolve(null);
    },
    stop() {
      stopped = true;
      generation++;
    },
  };
}
