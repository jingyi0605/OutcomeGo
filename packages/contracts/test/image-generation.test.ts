import { expect, test } from "bun:test";
import { Schema } from "effect";
import { ComputerTurnRequest, CreateBotInput, UpdateBotInput, type BotView } from "../src";
import {
  GENERATE_IMAGE_TOOL,
  parseGenerateImageInput,
  parseImageGenerationSettingsInput,
  parseImageGenerationTestInput,
  type ImageModelView,
} from "../src/image-generation";
import { firstPartyNamespaceDescription } from "../src/tool-contracts";

const model = { providerId: "openrouter", modelId: "provider/image" };
const empty = { model: null, editModel: null, maxCallsPerTurn: null };

test("requires explicit settings and validates model dependencies and call limits", () => {
  expect(parseImageGenerationSettingsInput(empty)).toEqual(empty);
  expect(parseImageGenerationSettingsInput({
    model: { providerId: " OpenRouter ", modelId: " provider/image " },
    editModel: model,
    maxCallsPerTurn: 100,
  })).toEqual({ model, editModel: model, maxCallsPerTurn: 100 });
  for (const invalid of [
    { model, maxCallsPerTurn: 1 },
    { editModel: null, maxCallsPerTurn: 1 },
    { model, editModel: null },
    { ...empty, editModel: model },
    { ...empty, model: { ...model, providerId: "?" } },
    { ...empty, maxCallsPerTurn: 0 },
    { ...empty, maxCallsPerTurn: 101 },
    { ...empty, maxCallsPerTurn: 2.5 },
    { ...empty, maxCallsPerTurn: "1" },
  ]) {
    expect(() => parseImageGenerationSettingsInput(invalid)).toThrow();
  }
});

test("validates ordered image paths, dimensions, names, and prompts", () => {
  const input = {
    prompt: "Add a tree",
    input_images: Array.from({ length: 16 }, (_, index) => `/workspace/${index}.png`),
    filename: "../../树图.jpg",
    size: "01024x512",
  };
  expect(parseGenerateImageInput(input)).toEqual(input);
  for (const invalid of [
    { input_images: [] },
    { input_images: [...input.input_images, "extra"] },
    { input_images: [""] },
    { filename: 42 },
    { size: "auto" },
    { size: "1x22" },
    { size: "1024X1024" },
    { prompt: " " },
    { prompt: "a".repeat(32_001) },
  ]) {
    expect(() => parseGenerateImageInput({ ...input, ...invalid })).toThrow();
  }
});

test("test requests distinguish both modes and catalog capabilities may be unknown", () => {
  for (const mode of ["generate", "edit"] as const) {
    expect(parseImageGenerationTestInput({ ...model, mode })).toEqual({ ...model, mode });
  }
  expect(() => parseImageGenerationTestInput(model)).toThrow();
  const candidate: ImageModelView = {
    modelId: model.modelId, name: "Image", editing: null, textToImage: null, maxInputImages: null,
  };
  expect(candidate).toMatchObject({ editing: null, textToImage: null, maxInputImages: null });
});

test("robot toggle is optional and cannot be set on creation", () => {
  const decode = Schema.decodeUnknownSync(UpdateBotInput);
  const encode = Schema.encodeSync(UpdateBotInput);
  const view: Pick<BotView, "imageGenerationEnabled"> = { imageGenerationEnabled: false };
  expect(encode(decode(view))).toEqual(view);
  expect(decode({})).toEqual({});
  expect(() => decode({ imageGenerationEnabled: "true" })).toThrow();
  expect(Schema.decodeUnknownSync(CreateBotInput)({
    clientRequestId: "test-request", imageGenerationEnabled: true,
  })).not.toHaveProperty("imageGenerationEnabled");
});

test("turn decoding accepts old requests and ignores unknown fields", () => {
  const request = {
    runId: "run", botId: "bot", contextSessionId: "context", conversationId: "conversation",
    sessionPath: null, content: "Generate a tree", clientMessageId: "message", cwd: "/workspace",
    instructions: "", channelId: "channel", deliveryId: null, accessMode: "full", model: "chat",
    reasoning: "high",
  } satisfies ComputerTurnRequest;
  const decode = Schema.decodeUnknownSync(ComputerTurnRequest);
  const imageGeneration = { generateModel: model, editModel: model, maxCallsPerTurn: 1 };
  expect(decode({ ...request, futureField: true })).toEqual(request);
  expect(decode({ ...request, imageGeneration })).toEqual({ ...request, imageGeneration });
  expect(() => decode({ ...request, imageGeneration: { ...imageGeneration, maxCallsPerTurn: 0 } })).toThrow();
  expect(Schema.decodeUnknownSync(ComputerTurnRequest.omit("imageGeneration"))({
    ...request, imageGeneration,
  })).toEqual(request);
});

test("both namespaces describe the tool only when it is available", () => {
  for (const worker of [true, false]) {
    expect(firstPartyNamespaceDescription(["Read"], { worker })).not.toContain("GenerateImage");
    expect(firstPartyNamespaceDescription(["GenerateImage"], { worker })).toContain("GenerateImage");
  }
  for (const text of ["pixel dimensions", "attachment path", "previous result", "external provider", "delivery instructions"]) {
    expect(GENERATE_IMAGE_TOOL.description).toContain(text);
  }
});
