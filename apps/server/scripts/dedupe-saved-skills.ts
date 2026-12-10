// One-off cleanup of saved skills that share a name (for example `taobao-search-and-negotiate`,
// `…-2`, `…-3`). The most recently updated skill of each name stays; the older copies are removed
// through the library's own delete, so their folders go too. Without --apply nothing is changed.
// Review the dry-run output first: the older copies may hold steps the newest one lacks.
//
// From the repository root. The agent-data share must be mounted: bash scripts/dev/debug.sh mount
//   (set -a; . ./.env; set +a; bun apps/server/scripts/dedupe-saved-skills.ts)
//   (set -a; . ./.env; set +a; bun apps/server/scripts/dedupe-saved-skills.ts --apply)
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createPrismaClient } from "@outcomego/db";
import { AgentDataStore, groupDuplicateSkills } from "@outcomego/messaging";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; load the repository .env first`);
  return value;
};

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply")) throw new Error(`Unknown argument: ${args.join(" ")}`);
const apply = args.includes("--apply");

const prisma = createPrismaClient(required("DATABASE_URL"));
const agentData = new AgentDataStore(prisma, {
  root: required("OUTCOMEGO_AGENT_DATA_ROOT"),
  workspaceRoot: required("OUTCOMEGO_WORKSPACE_ROOT"),
});

try {
  // Without the share, deleting a skill folder would "succeed" against a directory that is not there.
  const workflows = join(agentData.root, "workflows");
  if (!(await stat(workflows).then((entry) => entry.isDirectory(), () => false))) {
    throw new Error(`${workflows} does not exist; mount the share first: bash scripts/dev/debug.sh mount`);
  }
  const skills = await prisma.savedSkill.findMany({ orderBy: { updatedAt: "desc" } });
  const groups = groupDuplicateSkills(skills);
  console.log(`${skills.length} saved skills, ${groups.length} names with duplicates`);
  for (const { keep, remove } of groups) {
    console.log(`\n${JSON.stringify(keep.name)}  keep ${keep.slug} (${keep.updatedAt.toISOString()}, ${keep.body.length} chars)`);
    for (const skill of remove) {
      console.log(`  ${apply ? "delete" : "would delete"} ${skill.slug} (${skill.updatedAt.toISOString()}, ${skill.body.length} chars)`);
      if (apply && !(await agentData.deleteLibrarySkill(skill.id))) console.log(`    ${skill.slug} was already gone`);
    }
  }
  if (!apply && groups.length) console.log("\nNothing changed. Re-run with --apply to delete the older copies.");
} finally {
  await prisma.$disconnect();
}
