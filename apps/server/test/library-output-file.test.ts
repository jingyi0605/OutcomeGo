import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, rmdir, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssetRef } from "@outcomego/contracts";
import type { PrismaClient } from "@outcomego/db";
import { AssetStore, collectOutcomeOutputFiles } from "@outcomego/messaging";
import { materializeOutputAsset, materializeOutputAssets, outcomeOutputFileResponse } from "../src/services/outcome-output-file";

const roots: string[] = [];
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function fixture(fileName = "季度'记录.md") {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "outcomego-library-output-"));
  roots.push(workspaceRoot);
  const outcomeId = crypto.randomUUID();
  const workItemId = crypto.randomUUID();
  const outputId = crypto.randomUUID();
  const directory = join(workspaceRoot, "outcomes", outcomeId, workItemId);
  const filePath = join(directory, fileName);
  await mkdir(directory, { recursive: true });
  await writeFile(filePath, "0123456789");
  const output = { id: outputId, outcomeId, workItemId, kind: "file", contentRef: `outcomes/${outcomeId}/${workItemId}/${fileName}`, assetRef: null as AssetRef | null };
  const published: Array<{ assetId: string }> = [];
  const steps: string[] = [];
  const prisma = {
    outcomeOutput: {
      findFirst: async ({ where }: { where: { id: string; outcomeId: string } }) =>
        where.id === outputId && where.outcomeId === outcomeId ? output : null,
      findMany: async () => output.assetRef ? [] : [output],
    },
    $transaction: async (perform: (tx: unknown) => Promise<unknown>) => {
      steps.push("transaction");
      return perform({
        $executeRaw: async (_sql: TemplateStringsArray, name: string) => {
          expect(name).toMatch(/^human-receipt-asset:asset:[a-f0-9]{64}$/);
          steps.push("lock");
        },
        outcomeOutput: {
          updateMany: async ({ data }: { data: { assetRef: AssetRef } }) => {
            steps.push("output");
            output.assetRef = data.assetRef;
            return { count: 1 };
          },
        },
        libraryEntry: {
          updateMany: async ({ where, data }: { where: { dedupeKey: string }; data: AssetRef }) => {
            expect(where.dedupeKey).toBe(`output:${outputId}`);
            steps.push("entry");
            published.push(data);
            return { count: 1 };
          },
        },
      });
    },
  } as unknown as Pick<PrismaClient, "outcomeOutput" | "$transaction">;
  const assetStore = new AssetStore({ root: join(workspaceRoot, ".assets"), allowedFileRoots: [workspaceRoot] });
  const assets: Pick<AssetStore, "ingestSource" | "normalizeRefs"> = {
    ingestSource: (source) => {
      steps.push("ingest");
      return assetStore.ingestSource(source);
    },
    normalizeRefs: (refs) => {
      steps.push("normalize");
      return assetStore.normalizeRefs(refs);
    },
  };
  const input = { prisma, assets, workspaceRoot, outcomeId, workItemId, outputId };
  const url = `http://outcomego.test/api/v0/outcomes/${outcomeId}/outputs/${outputId}/file`;
  const download = (init?: RequestInit) => outcomeOutputFileResponse(prisma, workspaceRoot, new Request(url, init), outcomeId, outputId);
  return { ...input, output, input, directory, filePath, download, published, steps, url };
}

test("materialization ingests outside the transaction, publishes under the GC lock, and is idempotent", async () => {
  const { input, output, published, steps } = await fixture();
  await materializeOutputAssets(input);
  expect(steps).toEqual(["ingest", "transaction", "lock", "normalize", "output", "entry"]);
  expect(output.assetRef).toMatchObject({ fileName: "季度'记录.md", byteSize: 10 });
  expect(published).toEqual([expect.objectContaining({ assetId: output.assetRef?.assetId })]);
  expect(output.assetRef).toEqual(await materializeOutputAsset(input));
  await materializeOutputAssets(input);
  expect(published).toHaveLength(1);
  expect(steps).toHaveLength(6);
});

test("oversized output keeps its metadata and supports bounded range downloads without ingestion", async () => {
  const fileName = "large.pdf";
  const { input, output, steps, filePath, download, workspaceRoot } = await fixture(fileName);
  const byteSize = 25 * 1024 * 1024 + 1;
  await truncate(filePath, byteSize);
  const { files } = await collectOutcomeOutputFiles(workspaceRoot, input);
  expect(files).toEqual([{ contentRef: output.contentRef, fileMeta: { fileName, mimeType: "application/pdf", byteSize } }]);
  await expect(materializeOutputAsset(input)).rejects.toMatchObject({ status: 413, code: "asset_too_large" });
  expect(steps).toEqual([]);
  const response = await download({ headers: { range: "bytes=1-3" } });
  expect(response.status).toBe(206);
  expect(response.headers.get("content-range")).toBe(`bytes 1-3/${byteSize}`);
  expect(await response.text()).toBe("123");
});

test("output download forces safe attachments, UTF-8 filenames, and no-store with range and HEAD support", async () => {
  const { download, output } = await fixture();
  const response = await download();
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("0123456789");
  expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-disposition")).toBe("attachment; filename=\"attachment.md\"; filename*=UTF-8''%E5%AD%A3%E5%BA%A6%27%E8%AE%B0%E5%BD%95.md");
  const head = await download({ method: "HEAD", headers: { range: "bytes=-3" } });
  expect(head.status).toBe(206);
  expect(head.headers.get("content-length")).toBe("3");
  expect(head.body).toBeNull();
  expect((await download({ headers: { range: "bytes=10-" } })).status).toBe(416);
  expect(output.assetRef).toBeNull();
});

test("missing files and escaped paths are rejected without publishing or opening bytes", async () => {
  const { input, output, filePath, directory, download, workspaceRoot, steps } = await fixture();
  const outside = join(workspaceRoot, "private.md");
  await writeFile(outside, "outside work item");
  await rm(filePath);
  await expect(download()).rejects.toMatchObject({ status: 404, code: "output_file_missing" });
  await expect(materializeOutputAsset(input)).rejects.toMatchObject({ status: 404, code: "output_file_missing" });
  await symlink(outside, filePath);
  await expect(download()).rejects.toMatchObject({ status: 403, code: "output_path_forbidden" });
  await expect(materializeOutputAsset(input)).rejects.toMatchObject({ status: 403, code: "output_path_forbidden" });
  output.contentRef = `outcomes/${input.outcomeId}/${input.workItemId}/../private.md`;
  await expect(download()).rejects.toMatchObject({ status: 403, code: "output_path_forbidden" });
  await expect(materializeOutputAssets(input)).resolves.toBeUndefined();
  expect(steps).toEqual([]);
  await rm(filePath);
  await rmdir(directory);
  await symlink(workspaceRoot, directory);
  output.contentRef = `outcomes/${input.outcomeId}/${input.workItemId}/private.md`;
  await expect(download()).rejects.toMatchObject({ status: 403, code: "output_path_forbidden" });
});

test("output reads require a matching identifier and a file output", async () => {
  const { prisma, workspaceRoot, output, outputId, url, download } = await fixture();
  await expect(outcomeOutputFileResponse(prisma, workspaceRoot, new Request(url), crypto.randomUUID(), outputId))
    .rejects.toMatchObject({ status: 404, code: "output_not_found" });
  output.kind = "final_result";
  await expect(download()).rejects.toMatchObject({ status: 400, code: "output_not_a_file" });
});
