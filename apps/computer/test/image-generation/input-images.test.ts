import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IMAGE_GENERATION_MAX_BYTES } from "@outcomego/contracts/image-generation";
import { loadInputImages } from "../../src/image-generation/input-images";
import { SAMPLE_IMAGE } from "../../src/image-generation/sample-image";

const signal = new AbortController().signal;

test("reads relative, file URL, and owner upload paths through the agent data alias", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "image-input-")));
  const previous = process.env.OUTCOMEGO_AGENT_DATA_ROOT;
  const ownerBotId = crypto.randomUUID();
  const workspaceRoot = join(root, "workspace");
  const actualData = join(root, "sand-data");
  const trustedBase = join(root, "agent-data");
  const uploads = join(actualData, "agents", ownerBotId, "attachments");
  const anotherBotId = crypto.randomUUID();
  const anotherOwner = join(actualData, "agents", anotherBotId, "attachments");
  const local = join(workspaceRoot, "first.jpg");
  const ownerPath = join(trustedBase, "agents", ownerBotId, "attachments", "photo.png");
  const ownAvatarAlias = join(trustedBase, "agents", ownerBotId, "avatar.png");
  const ownAvatarCanonical = join(actualData, "agents", ownerBotId, "avatar.png");
  const teammateAvatar = join(trustedBase, "agents", anotherBotId, "avatar.png");
  const escapedAvatar = join(trustedBase, "agents", anotherBotId, "avatar.jpg");
  const nonAvatarInAgentDir = join(trustedBase, "agents", anotherBotId, "other.png");
  const input = (paths: string[]) => loadInputImages({ paths, cwd: workspaceRoot, workspaceRoot, ownerBotId, signal });
  try {
    await Promise.all([workspaceRoot, uploads, anotherOwner].map((path) => mkdir(path, { recursive: true })));
    await symlink(actualData, trustedBase);
    process.env.OUTCOMEGO_AGENT_DATA_ROOT = trustedBase;
    const outside = join(root, "outside.png");
    const someoneElsesImage = join(anotherOwner, "photo.png");
    await Promise.all([local, ownerPath, ownAvatarCanonical, teammateAvatar, nonAvatarInAgentDir, outside, someoneElsesImage].map((path) => writeFile(path, SAMPLE_IMAGE.bytes)));
    await symlink(outside, join(workspaceRoot, "escape.png"));
    await symlink(someoneElsesImage, escapedAvatar);
    const images = await input(["first.jpg", pathToFileURL(ownerPath).href, ownAvatarAlias, ownAvatarCanonical, pathToFileURL(teammateAvatar).href]);
    expect(images.map(({ fileName, mimeType }) => ({ fileName, mimeType }))).toEqual([
      { fileName: "first.jpg", mimeType: "image/png" },
      { fileName: "photo.png", mimeType: "image/png" },
      { fileName: "avatar.png", mimeType: "image/png" },
      { fileName: "avatar.png", mimeType: "image/png" },
      { fileName: "avatar.png", mimeType: "image/png" },
    ]);
    expect(images.every(({ bytes }) => bytes.equals(SAMPLE_IMAGE.bytes))).toBe(true);
    for (const path of ["escape.png", "missing.png", outside, someoneElsesImage, escapedAvatar, nonAvatarInAgentDir]) {
      await expect(input([path])).rejects.toThrow("Copy it to the workspace first");
    }
    expect(await readFile(ownerPath)).toEqual(SAMPLE_IMAGE.bytes);
    expect(await readFile(local)).toEqual(SAMPLE_IMAGE.bytes);
  } finally {
    if (previous === undefined) delete process.env.OUTCOMEGO_AGENT_DATA_ROOT;
    else process.env.OUTCOMEGO_AGENT_DATA_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("limits input counts, individual and total size, and file signatures", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "image-size-")));
  const input = (paths: string[]) => loadInputImages({
    paths, cwd: root, workspaceRoot: root, ownerBotId: crypto.randomUUID(), signal,
  });
  try {
    await writeFile(join(root, "fake.png"), "not an image");
    await writeFile(join(root, "large.png"), SAMPLE_IMAGE.bytes);
    await truncate(join(root, "large.png"), IMAGE_GENERATION_MAX_BYTES + 1);
    await expect(input(["fake.png"])).rejects.toThrow("PNG, JPEG, or WEBP");
    await expect(input(["large.png"])).rejects.toThrow("exceeds 20 MiB");
    await expect(input(Array(17).fill("fake.png"))).rejects.toThrow("At most 16");
    await truncate(join(root, "large.png"), IMAGE_GENERATION_MAX_BYTES);
    await expect(input(["large.png", "large.png", "large.png"])).rejects.toThrow("50 MiB in total");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
