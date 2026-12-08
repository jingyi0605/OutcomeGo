import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  IMAGE_GENERATION_MAX_BYTES,
  IMAGE_GENERATION_MAX_INPUTS,
  IMAGE_GENERATION_MAX_TOTAL_INPUT_BYTES,
} from "@outcomego/contracts/image-generation";
import { agentReadStream } from "../agent-file-stream";
import { attachmentPath, attachmentRoots, resolveAgentAvatarPath } from "../runtime/attachments";
import { imageMimeType, type InputImage } from "./response";

export async function loadInputImages({ paths, cwd, workspaceRoot, ownerBotId, signal }: {
  paths: readonly string[];
  cwd: string;
  workspaceRoot: string;
  ownerBotId: string;
  signal: AbortSignal;
}): Promise<InputImage[]> {
  if (paths.length > IMAGE_GENERATION_MAX_INPUTS) throw new Error(`At most ${IMAGE_GENERATION_MAX_INPUTS} input images are supported.`);
  const trustedBase = process.env.OUTCOMEGO_AGENT_DATA_ROOT ?? "/home/box/agent-data";
  const roots = attachmentRoots(ownerBotId, workspaceRoot);
  const protectedRoot = await realpath(trustedBase).catch(() => resolve(trustedBase));
  const images: InputImage[] = [];
  let totalBytes = 0;
  for (const [index, value] of paths.entries()) {
    signal.throwIfAborted();
    const label = `Input image ${index + 1}`;
    const { canonical, size } = await (async () => {
      try {
        const path = value.startsWith("file:") ? fileURLToPath(value) : value;
        const canonical = (await resolveAgentAvatarPath(cwd, path, trustedBase))
          ?? await attachmentPath(cwd, path, roots, trustedBase);
        const info = await stat(canonical);
        if (!info.isFile()) throw new Error();
        return { canonical, size: info.size };
      } catch {
        throw new Error(`${label} must be an existing file in the workspace, the owning robot's uploads, or an agent/group avatar file. Copy it to the workspace first.`);
      }
    })();
    const checkSize = (bytes: number) => {
      if (bytes > IMAGE_GENERATION_MAX_BYTES) throw new Error(`${label} exceeds 20 MiB.`);
      if (totalBytes + bytes > IMAGE_GENERATION_MAX_TOTAL_INPUT_BYTES) throw new Error("Input images exceed 50 MiB in total.");
    };
    checkSize(size);
    signal.throwIfAborted();
    const reader = agentReadStream(canonical, signal, { protectedRoot });
    const chunks: Buffer[] = [];
    let bytesRead = 0;
    try {
      await pipeline(reader.stream, new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytesRead += chunk.byteLength;
          try {
            checkSize(bytesRead);
          } catch (error) {
            return done(error as Error);
          }
          done(null, chunk);
        },
      }), new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk);
          done();
        },
      }), { signal });
      await reader.done.catch(() => {
        signal.throwIfAborted();
        throw new Error(`${label} could not be read. Copy it to the workspace first.`);
      });
    } finally {
      reader.cancel();
      await reader.done.catch(() => {});
    }
    const bytes = Buffer.concat(chunks, bytesRead);
    const mimeType = imageMimeType(bytes);
    if (!mimeType) throw new Error(`${label} must be PNG, JPEG, or WEBP.`);
    totalBytes += bytesRead;
    images.push({ bytes, mimeType, fileName: basename(canonical) });
  }
  return images;
}
