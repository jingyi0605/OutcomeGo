import { expect, mock, test } from "bun:test";
import { OutcomeGoClientError } from "@outcomego/client-core";
import type { ImageGenerationSettingsInput, ImageGenerationSettingsView, ImageGenerationTestInput } from "@outcomego/contracts/image-generation";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { IMAGE_TEST_DEADLINE_MS } from "../src/renderer/lib/request-errors";

const generation = { providerId: "openai", modelId: "image" };
const editor = { providerId: "openrouter", modelId: "editor" };
const initial: ImageGenerationSettingsView = {
  model: generation, editModel: editor, effectiveEditModel: editor, maxCallsPerTurn: 3,
  providers: [
    { providerId: "openai", name: "OpenAI", models: [{ modelId: "image", name: "Image", editing: null, textToImage: null, maxInputImages: null }] },
    { providerId: "openrouter", name: "OpenRouter", models: [{ modelId: "editor", name: "Edit", editing: true, textToImage: false, maxInputImages: 1 }] },
  ],
  catalogError: null,
};

async function withDom(run: (dom: ReturnType<typeof parseHTML>, render: (content: ReactNode) => Promise<void>) => Promise<void>) {
  const dom = parseHTML("<html><body><main></main></body></html>");
  Object.defineProperty(dom.document, "hidden", { value: true });
  const storage = { getItem: () => "en" };
  const globals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.document, navigator: dom.window.navigator,
    localStorage: storage, matchMedia: () => ({ matches: true }), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { I18nProvider } = await import("../src/renderer/lib/i18n");
  const { ResourceActivityProvider } = await import("../src/renderer/hooks/resource-activity");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.querySelector("main")!);
  try {
    await run(dom, async (content) => {
      await act(async () => root.render(
        <I18nProvider><ResourceActivityProvider active={false}>{content}</ResourceActivityProvider></I18nProvider>
      ));
    });
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("tests saved models, applies selections, resumes inheritance, and clears while retaining the limit", async () => {
  await withDom(async ({ document }, render) => {
    const { ImageGenerationSettings } = await import("../src/renderer/components/outcomego/settings/image-generation");
    const next = {
      ...initial,
      providers: [...initial.providers, {
        providerId: "magpie", name: "Magpie",
        models: [{ modelId: "codex/gpt-image-2", name: "GPT Image", editing: null, textToImage: true, maxInputImages: null }],
      }],
    };
    const read = mock(async () => next);
    const write = mock(async (input: ImageGenerationSettingsInput) => ({
      ...initial, ...input, effectiveEditModel: input.editModel ?? input.model, providers: [],
    }));
    const runTest = mock(async (input: ImageGenerationTestInput, signal?: AbortSignal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      return { ok: input.mode === "generate", message: "Provider response", durationMs: 5 };
    });
    await render(<ImageGenerationSettings client={{
      imageGenerationSettings: read, updateImageGenerationSettings: write, testImageGeneration: runTest,
    }} />);
    const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((element) => element.textContent === text)!;
    const click = async (element: HTMLElement) => act(async () => element.click());
    const select = async (label: string, value: string) => {
      const control = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
      Object.defineProperty(control, "value", { configurable: true, value });
      try {
        await act(async () => control.dispatchEvent(new document.defaultView!.Event("change", { bubbles: true })));
      } finally {
        Reflect.deleteProperty(control, "value");
      }
    };
    expect(document.querySelector("main")?.textContent).toContain("may incur a charge");
    expect(document.querySelector("main")?.textContent).toContain("uploaded to the chosen provider");
    expect(document.querySelector("main")?.textContent).toContain("Editing only");
    expect(document.querySelector("option[value=openrouter]")?.textContent).toBe("OpenRouter");
    expect(document.querySelector('select[aria-label="Separate edit model"] option[value=editor]')?.textContent).toBe("Edit");
    expect(document.querySelector("datalist")).toBeNull();
    expect(button("Apply").disabled).toBe(true);
    expect(IMAGE_TEST_DEADLINE_MS).toBe(135_000);
    await click(button("Test generation"));
    await click(button("Test editing"));
    expect(runTest.mock.calls.map(([input]) => input)).toEqual([
      { ...generation, mode: "generate" }, { ...editor, mode: "edit" },
    ]);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Provider response");
    await click(document.querySelector<HTMLElement>('[aria-label="Use a separate edit model"]')!);
    expect(button("Test editing").disabled).toBe(true);
    await click(button("Apply"));
    expect(write.mock.calls.at(-1)?.[0]).toEqual({ model: generation, editModel: null, maxCallsPerTurn: 3 });
    expect(runTest).toHaveBeenCalledTimes(2);
    await click(button("Test editing"));
    expect(runTest.mock.calls.at(-1)?.[0]).toEqual({ ...generation, mode: "edit" });
    await select("Generation model · Provider", "magpie");
    expect(button("Apply").disabled).toBe(true);
    expect(document.querySelector('select[aria-label="Generation model"] option[value="codex/gpt-image-2"]')?.textContent).toBe("GPT Image");
    await select("Generation model", "codex/gpt-image-2");
    expect(button("Test generation").disabled).toBe(true);
    await click(button("Apply"));
    const magpie = { providerId: "magpie", modelId: "codex/gpt-image-2" };
    expect(write.mock.calls.at(-1)?.[0]).toEqual({ model: magpie, editModel: null, maxCallsPerTurn: 3 });
    expect(runTest.mock.calls.at(-1)?.[0]).toEqual({ ...magpie, mode: "generate" });
    expect(button("Apply").disabled).toBe(true);
    await click(button("Clear generation model"));
    await click(button("Apply"));
    expect(write.mock.calls.at(-1)?.[0]).toEqual({ model: null, editModel: null, maxCallsPerTurn: 3 });
    expect(runTest).toHaveBeenCalledTimes(4);
    expect(button("Test editing").disabled).toBe(true);
  });
});

test("shows offline saved values, keeps a failed draft, and hides settings on a legacy server", async () => {
  await withDom(async ({ document }, render) => {
    const { ImageGenerationSettings } = await import("../src/renderer/components/outcomego/settings/image-generation");
    const update = mock(async () => { throw new Error("Temporarily offline"); });
    const runTest = async () => ({ ok: true, message: "", durationMs: 1 });
    await render(<>
      <div id="offline"><ImageGenerationSettings client={{
        imageGenerationSettings: async () => ({ ...initial, providers: [], catalogError: "Computer unavailable" }),
        updateImageGenerationSettings: update, testImageGeneration: runTest,
      }} /></div>
      <div id="old"><ImageGenerationSettings client={{
        imageGenerationSettings: async () => { throw new OutcomeGoClientError("Not found", "not_found", 404); },
        updateImageGenerationSettings: update, testImageGeneration: runTest,
      }} /></div>
    </>);
    expect(document.querySelector("#old section")).toBeNull();
    expect(document.querySelector("#offline [role=alert]")?.textContent).toBe("Computer unavailable");
    const selection = document.querySelector<HTMLSelectElement>('#offline [aria-label="Generation model"]')!;
    expect(selection.querySelector("option[value=image]")?.selected).toBe(true);
    const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("#offline button")]
      .find((element) => element.textContent === text)!;
    await act(async () => button("Clear generation model").click());
    await act(async () => button("Apply").click());
    expect(document.querySelector("#offline")?.textContent).toContain("Temporarily offline");
    expect(selection.querySelector("option[value=image]")).toBeNull();
  });
});

test("an unset generation model defaults to the connected dialogue provider's catalog", async () => {
  await withDom(async ({ document }, render) => {
    const { ImageGenerationSettings } = await import("../src/renderer/components/outcomego/settings/image-generation");
    await render(<ImageGenerationSettings preferredProviderId="openrouter" client={{
      imageGenerationSettings: async () => ({ ...initial, model: null, editModel: null, effectiveEditModel: null }),
      updateImageGenerationSettings: async () => initial,
      testImageGeneration: async () => ({ ok: false, message: "", durationMs: 0 }),
    }} />);
    expect(document.querySelector<HTMLOptionElement>('select[aria-label="Generation model · Provider"] option[value=openrouter]')?.selected).toBe(true);
    expect(document.querySelector('select[aria-label="Generation model"] option[value=editor]')?.textContent).toBe("Edit");
  });
});

test("bot toggle uses the saved-settings-only read and hides when unsupported", async () => {
  await withDom(async ({ document }, render) => {
    const { BotImageGenerationSetting } = await import("../src/renderer/components/outcomego/settings/bot-image-generation-setting");
    const read = mock(async (_options?: { catalog?: boolean }, _signal?: AbortSignal) => ({
      ...initial, model: null, editModel: null, effectiveEditModel: null,
    }));
    const update = mock(async () => {});
    await render(<>
      <div id="enabled"><BotImageGenerationSetting active enabled onUpdate={update} client={{ imageGenerationSettings: read }} /></div>
      <div id="old"><BotImageGenerationSetting active enabled={undefined} onUpdate={update} client={{ imageGenerationSettings: read }} /></div>
    </>);
    expect(document.querySelector("#old button")).toBeNull();
    expect(document.querySelector("#enabled")?.textContent).toContain("Configure a generation model");
    expect(read.mock.calls[0]?.[0]).toEqual({ catalog: false });
    await act(async () => document.querySelector<HTMLElement>("#enabled button")!.click());
    expect(update).toHaveBeenCalledWith({ imageGenerationEnabled: false });
  });
});
