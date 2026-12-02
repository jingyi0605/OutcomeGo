import { expect, test } from "bun:test";
import { createPrismaClient } from "@outcomego/db";
import { resolveTurnImageGeneration } from "../src/image-generation";

const databaseUrl = process.env.OUTCOMEGO_TEST_DATABASE_URL;

test.skipIf(!databaseUrl)("resolves current configuration only for enabled robots and eligible children", async () => {
  const prisma = createPrismaClient(databaseUrl!);
  const parent = await prisma.bot.create({
    data: { name: "Parent", defaultDirectory: "/workspace", imageGenerationEnabled: true },
  });
  const child = await prisma.bot.create({ data: { name: "Child", defaultDirectory: "/workspace" } });
  const resolve = (subagentType?: string, parentBotId: string | null = parent.id) =>
    resolveTurnImageGeneration(prisma, { botId: subagentType ? child.id : parent.id, subagentType, parentBotId });
  try {
    await prisma.imageGenerationSettings.deleteMany();
    expect(await resolve()).toBeNull();
    const settings = await prisma.imageGenerationSettings.create({
      data: { providerId: "openai", modelId: "generator", maxCallsPerTurn: 4 },
    });
    const generateModel = { providerId: "openai", modelId: "generator" };
    const inherited = { generateModel, editModel: generateModel, maxCallsPerTurn: 4 };
    expect(await resolve()).toEqual(inherited);
    expect(await resolve("executor")).toEqual(inherited);
    expect(await resolve("knowledgeWork")).toEqual(inherited);
    for (const kind of ["computerUse", "videoReview", "watchVideo"]) expect(await resolve(kind)).toBeNull();
    expect(await resolve("executor", null)).toBeNull();
    expect(await resolve("executor", crypto.randomUUID())).toBeNull();
    await prisma.bot.update({ where: { id: parent.id }, data: { imageGenerationEnabled: false } });
    expect(await resolve()).toBeNull();
    expect(await resolve("knowledgeWork")).toBeNull();
    await prisma.bot.update({ where: { id: parent.id }, data: { imageGenerationEnabled: true, status: "archived" } });
    expect(await resolve("executor")).toBeNull();
    await prisma.bot.update({ where: { id: parent.id }, data: { status: "active" } });
    await prisma.imageGenerationSettings.update({
      where: { id: settings.id }, data: { editProviderId: "openrouter", editModelId: "editor", maxCallsPerTurn: null },
    });
    expect(await resolve("knowledgeWork")).toEqual({
      generateModel, editModel: { providerId: "openrouter", modelId: "editor" }, maxCallsPerTurn: null,
    });
    await prisma.imageGenerationSettings.update({
      where: { id: settings.id }, data: { providerId: null, modelId: null, editProviderId: null, editModelId: null },
    });
    expect(await resolve()).toBeNull();
  } finally {
    await prisma.imageGenerationSettings.deleteMany();
    await prisma.bot.deleteMany({ where: { id: { in: [parent.id, child.id] } } });
    await prisma.$disconnect();
  }
});
