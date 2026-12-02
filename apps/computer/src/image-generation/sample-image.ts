import type { InputImage } from "./response";

export const SAMPLE_IMAGE: InputImage = {
  bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQAAAAB0CZXLAAAALklEQVR4nO3KoQ0AAAgDsP3/NHgUIchWNwEAOKpBEARBEARBEARBEAThOwAALDXVrfhqvSJZowAAAABJRU5ErkJggg==", "base64"),
  mimeType: "image/png",
  fileName: "square.png",
};
export const IMAGE_TEST_PROMPTS = {
  generate: "Draw a small blue square centered on a plain white background.",
  edit: "Change the white square at the center of this image to blue. Keep the background black.",
} as const;
