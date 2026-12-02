import type { TurnImageGeneration } from "@outcomego/contracts/image-generation";
import { subagentUsesParentConnectors } from "@outcomego/contracts/task-configuration";
import type { PrismaClient } from "@outcomego/db";

export async function resolveTurnImageGeneration(prisma: PrismaClient, {
  botId, subagentType, parentBotId,
}: {
  botId: string;
  subagentType?: string | null;
  parentBotId?: string | null;
}): Promise<TurnImageGeneration | null> {
  if (subagentType && !subagentUsesParentConnectors(subagentType)) return null;
  const ownerId = subagentType ? parentBotId : botId;
  if (!ownerId) return null;
  const owner = await prisma.bot.findUnique({
    where: { id: ownerId },
    select: { status: true, imageGenerationEnabled: true },
  });
  if (!owner?.imageGenerationEnabled || owner.status === "archived") return null;
  const settings = await prisma.imageGenerationSettings.findUnique({ where: { id: "global" } });
  if (!settings?.providerId || !settings.modelId) return null;
  const generateModel = { providerId: settings.providerId, modelId: settings.modelId };
  const editModel = settings.editProviderId && settings.editModelId
    ? { providerId: settings.editProviderId, modelId: settings.editModelId }
    : generateModel;
  return { generateModel, editModel, maxCallsPerTurn: settings.maxCallsPerTurn };
}
