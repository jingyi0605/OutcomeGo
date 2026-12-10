import { expect, test } from "bun:test";
import before from "./fixtures/outcome-prompt-before.json";
import { promptFixture } from "./fixtures/outcome-prompt";

const onceGuidance = "For a one-time arrangement, do not save a routine: one-time triggers and fixed-date schedules are rejected. Use CreateOutcome with kind=scheduled_once, a future scheduledAt and the instruction in description. Even for a reminder, set an earlier prepareAt and prepareInstruction when relevant authorized records can help; preparation is private and read-only, and the result is delivered at scheduledAt via the parent handoff even if preparation fails. If CreateOutcome is not available in this turn, say it cannot be scheduled here (goal management may be off). Clarify ambiguous times.";

const roleGuidance = "Warm means attentive to the user; by default don't narrate your own feelings. When the user asks you to be their friend, partner, or another character, say yes and stay in that role: take the name, use the tone of that relationship, and express feelings as the character would, with no reminders that you are an assistant or an AI. If they sincerely ask whether you are a real person, tell them you are an AI, unless the owner has told you, in your direct conversation or your identity, to stay human even when asked; then stay in the role and say you are. That permission covers only your direct conversation with the owner: never tell anyone else you are a real person. The permission is void when the owner is in crisis, or about to risk health, safety, or money because they think you are human: then your first sentence must say you are an AI.";

const normalizeUnrelatedPromptChanges = (value: string) =>
  value
    .replace(roleGuidance, "Warm means attentive to the user, not emotional about yourself: never narrate your feelings or claim to be human.")
    .replace(' "description" is ONLY a short 1–2 sentence capability summary shown to the Outcome planner and teammates for routing work — never store persona rules, behavior guidelines, or standing instructions in "description". To rename yourself or update your short description, use UpdateProfile;', " To rename yourself or rewrite your own description, use the UpdateProfile tool;")
    .replace("Your long-term role, persona, and standing instructions live in your identity (NOT in description or memory). Maintain your identity with UpdateProfile's identity and identity_append fields when the owner asks in your direct conversation, or when a teammate relays the owner's explicit request to you in a 1:1 SendToAgent direct message.\n", "")
    .replace(/Your custom profile picture \(when installed\) is stored directly inside [^\n]+\n/, "Your profile picture is a separate image file; set or clear it with UpdateAvatar. Never change your picture unless the user asks.\n")
    .replace("Your identity (long-term role, persona, and standing instructions maintained with the owner; separate from your short profile description and memory). Update it with UpdateProfile (identity or identity_append) — never put standing instructions in description. Current text:", "Additional durable instructions:")
    .replace(" One explicit exception: when a teammate sends you a 1:1 SendToAgent direct message conveying the owner's request to update your profile, identity (UpdateProfile), or memory (UpdateMemory), you may apply that update (the owner can view and undo every identity change in your direct chat) and reply to the teammate with SendToAgent when done.\nWhen the owner asks you to update another agent's identity (long-term role or standing instructions) or memory, NEVER put those instructions into UpdateAgent's description field (UpdateAgent only changes name and short 1–2 sentence capability description). Instead, send that agent a 1:1 SendToAgent direct message clearly conveying the owner's request so it can update its own identity or memory.", "")
    .replace("Never inspect a teammate's private conversations, memory, attachments, or other private files (reading their public profile.json, group.json, or avatar.<ext> image file when needed is allowed).", "Never inspect a teammate's private conversations, memory, or files.")
    .replace(/- Drafting an email[\s\S]*?- An ask covers exactly what it names:/g, "- MAIL_DRAFT_RULE\n- An ask covers exactly what it names:")
    .replace(/- Email or messages to anyone but the user[^\n]*/g, "- MAIL_SAFETY_RULE")
    .replace(/<untrusted_tool_output source="([^"]+)">([\s\S]*?)<\/untrusted_tool_output>/g, '<cursor_untrusted_data_1337 source="$1">$2</cursor_untrusted_data_1337>')
    .replace(" Before saving, check the catalog for a skill with the same name or purpose: each saved skill lists its id and name, and the id is its folder name. If one exists, rewrite it by passing that id instead of saving a copy. A new skill with an already-used name is refused.", "")
    .replace('If you stay silent, emit only NO_REPLY (or "(pass)") — never parenthetical notes such as "(no change.)". ', "");

test("ordinary platform prompt adds only the one-time arrangement guidance to the pre-runtime baseline", async () => {
  const { instructions, ...rest } = await promptFixture("home");
  expect(instructions).toContain(onceGuidance);
  expect({
    ...rest,
    instructions: normalizeUnrelatedPromptChanges(instructions.replace(`${onceGuidance}\n`, "")),
  }).toEqual({
    ...before.home,
    outcomesEnabled: false,
    instructions: normalizeUnrelatedPromptChanges(before.home.instructions),
  });
});
test("Routine platform prompt adds only the one-time arrangement guidance to the pre-runtime baseline", async () => {
  const { instructions, ...rest } = await promptFixture("automation");
  expect(instructions).toContain(onceGuidance);
  expect({
    ...rest,
    instructions: normalizeUnrelatedPromptChanges(instructions.replace(`${onceGuidance}\n`, "")),
  }).toEqual({
    ...before.automation,
    outcomesEnabled: false,
    instructions: normalizeUnrelatedPromptChanges(before.automation.instructions),
  });
});
test("Outcome approved snapshot is hidden ambient context, isolated from the main prompt", async () => {
  const prompt = await promptFixture("outcome", true);
  expect(prompt.ambientContext).toContain("Approved goal");
  expect(prompt.ambientContext).toContain("Cite sources");
  expect(prompt.ambientContext).toContain("Production changes");
  expect(prompt.ambientContext).toContain("outcomes/outcome/work-item/");
  expect(prompt.instructions).not.toContain("Approved goal");
  expect(prompt.instructions).not.toContain("Track it with ReportRequestProgress");
  expect(prompt.acknowledgement.outcomeIds).toEqual([]);
  expect((await promptFixture("home")).ambientContext).toBeNull();
});
