import { Readable } from "node:stream";
import { ApiError } from "@outcomego/contracts";
import type { PrismaClient } from "@outcomego/db";
import { openOutcomeOutputFile } from "@outcomego/messaging";
import { rangedAttachmentResponse } from "../asset-http";

export { materializeOutputAsset, materializeOutputAssets } from "@outcomego/messaging";

export async function outcomeOutputFileResponse(
  prisma: Pick<PrismaClient, "outcomeOutput">,
  workspaceRoot: string,
  request: Request,
  outcomeId: string,
  outputId: string,
) {
  const output = await prisma.outcomeOutput.findFirst({
    where: { id: outputId, outcomeId },
    select: { outcomeId: true, workItemId: true, kind: true, contentRef: true },
  });
  if (!output) throw new ApiError(404, "output_not_found", "The output was not found");

  const { handle, fileMeta } = await openOutcomeOutputFile(workspaceRoot, output);
  try {
    const response = rangedAttachmentResponse(request, {
      ...fileMeta,
      read: (start, end) => Readable.toWeb(
        handle.createReadStream({ start, end, autoClose: true }),
      ) as unknown as ReadableStream<Uint8Array>,
    });
    if (!response.body) await handle.close();
    return response;
  } catch (error) {
    await handle.close();
    throw error;
  }
}
