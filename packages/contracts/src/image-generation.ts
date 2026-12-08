import { Schema } from "effect";
import { normalizeInferenceModelId, normalizeInferenceProviderId } from "./inference";
import { IMAGE_GENERATION_MAX_CALLS_LIMIT } from "./image-generation-limits";

export { IMAGE_GENERATION_MAX_CALLS_LIMIT } from "./image-generation-limits";

export const IMAGE_GENERATION_MAX_INPUTS = 16;
export const IMAGE_GENERATION_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_GENERATION_MAX_TOTAL_INPUT_BYTES = 50 * 1024 * 1024;
export const IMAGE_TOOL_TIMEOUT_MS = 300_000;
export const IMAGE_TEST_UPSTREAM_TIMEOUT_MS = 120_000;
export const IMAGE_TEST_SERVER_TIMEOUT_MS = 130_000;

const ImageModelRef = Schema.Struct({ providerId: Schema.String, modelId: Schema.String });
export type ImageModelRef = typeof ImageModelRef.Type;

export const TurnImageGeneration = Schema.Struct({
  generateModel: ImageModelRef,
  editModel: ImageModelRef,
  maxCallsPerTurn: Schema.NullOr(
    Schema.Number.pipe(Schema.int(), Schema.between(1, IMAGE_GENERATION_MAX_CALLS_LIMIT))
  ),
});
export type TurnImageGeneration = typeof TurnImageGeneration.Type;

export interface ImageGenerationSettingsInput {
  model: ImageModelRef | null;
  editModel: ImageModelRef | null;
  maxCallsPerTurn: number | null;
}

export interface ImageGenerationSettingsView extends ImageGenerationSettingsInput {
  effectiveEditModel: ImageModelRef | null;
  providers: ImageProviderView[];
  catalogError: string | null;
}

export interface ImageProviderView {
  providerId: string;
  name: string;
  models: ImageModelView[];
  message?: string;
}

export interface ImageModelView {
  modelId: string;
  name: string;
  textToImage: boolean | null;
  editing: boolean | null;
  maxInputImages: number | null;
}

export interface ImageGenerationTestInput extends ImageModelRef {
  mode: "generate" | "edit";
}

export interface ImageGenerationTestResult {
  ok: boolean;
  message: string;
  durationMs: number;
}

export interface GenerateImageInput {
  prompt: string;
  input_images?: string[];
  filename?: string;
  size?: string;
}

const MAX_PROMPT_LENGTH = 32_000;
const SIZE_FORMAT = "^\\d{2,5}x\\d{2,5}$";

export const GENERATE_IMAGE_TOOL = {
  name: "GenerateImage",
  description:
    "Generate an image or edit existing images when the user asks or the task clearly needs it. Each call may cost money and counts toward the per-turn limit. Pass size only when the user explicitly specifies pixel dimensions. For an uploaded image, pass the attachment path even if you can already see the image. You may also pass an agent's or group's custom avatar file (<agent-data>/agents/<id>/avatar.<ext>, PNG/JPEG/WEBP) directly in input_images when using an avatar as a reference. To continue editing, pass the path from the previous result. Input images are uploaded to the external provider, so include only those needed for this call. Use code for data charts, exact diagrams, cropping, resizing, or format conversion. Follow the delivery instructions in the result.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", minLength: 1, maxLength: MAX_PROMPT_LENGTH },
      input_images: {
        type: "array",
        items: { type: "string", minLength: 1 },
        minItems: 1,
        maxItems: IMAGE_GENERATION_MAX_INPUTS,
      },
      filename: { type: "string", description: "Preferred output filename stem." },
      size: { type: "string", pattern: SIZE_FORMAT, description: "Pixel dimensions as widthxheight." },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
} as const;

function objectInput(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected an object");
  }
  return value as Record<string, unknown>;
}

function modelRef(value: unknown): ImageModelRef {
  const { providerId, modelId } = objectInput(value);
  if (typeof providerId !== "string" || typeof modelId !== "string") {
    throw new Error("A model requires providerId and modelId strings");
  }
  return {
    providerId: normalizeInferenceProviderId(providerId),
    modelId: normalizeInferenceModelId(modelId),
  };
}

export function parseImageGenerationSettingsInput(value: unknown): ImageGenerationSettingsInput {
  const input = objectInput(value);
  if (!["model", "editModel", "maxCallsPerTurn"].every((key) => Object.hasOwn(input, key))) {
    throw new Error("model, editModel, and maxCallsPerTurn are required");
  }
  const model = input.model === null ? null : modelRef(input.model);
  const editModel = input.editModel === null ? null : modelRef(input.editModel);
  if (!model && editModel) throw new Error("An edit model requires a generation model");
  const { maxCallsPerTurn } = input;
  if (
    maxCallsPerTurn !== null &&
    (typeof maxCallsPerTurn !== "number" ||
      !Number.isInteger(maxCallsPerTurn) ||
      maxCallsPerTurn < 1 ||
      maxCallsPerTurn > IMAGE_GENERATION_MAX_CALLS_LIMIT)
  ) {
    throw new Error(`maxCallsPerTurn must be null or an integer from 1 to ${IMAGE_GENERATION_MAX_CALLS_LIMIT}`);
  }
  return { model, editModel, maxCallsPerTurn };
}

export function parseImageGenerationTestInput(value: unknown): ImageGenerationTestInput {
  const { mode } = objectInput(value);
  if (mode !== "generate" && mode !== "edit") throw new Error("mode must be generate or edit");
  return { ...modelRef(value), mode };
}

export function parseGenerateImageInput(value: unknown): GenerateImageInput {
  const { prompt, input_images, filename, size } = objectInput(value);
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) {
    throw new Error(`prompt must contain 1 to ${MAX_PROMPT_LENGTH} characters`);
  }
  if (
    input_images !== undefined &&
    (!Array.isArray(input_images) ||
      input_images.length < 1 ||
      input_images.length > IMAGE_GENERATION_MAX_INPUTS ||
      input_images.some((path) => typeof path !== "string" || !path.trim() || path.includes("\0")))
  ) {
    throw new Error(`input_images must contain 1 to ${IMAGE_GENERATION_MAX_INPUTS} non-empty file paths`);
  }
  if (filename !== undefined && typeof filename !== "string") throw new Error("filename must be a string");
  if (size !== undefined && (typeof size !== "string" || !new RegExp(SIZE_FORMAT).test(size))) {
    throw new Error("size must specify pixel dimensions as widthxheight, for example 1024x1024");
  }
  return { prompt, input_images, filename, size };
}
