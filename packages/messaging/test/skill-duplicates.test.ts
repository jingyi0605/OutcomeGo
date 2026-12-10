import { expect, test } from "bun:test";
import { agentSkillItem } from "../src/skill-catalog";
import { findSimilarSkills, findSkillByName, groupDuplicateSkills, skillNameKey } from "../src/skill-duplicates";

const skill = (slug: string, name: string, description = "", updatedAt = "2026-12-01T00:00:00Z") => ({
  id: `id-${slug}`,
  slug,
  name,
  description,
  updatedAt: new Date(updatedAt),
});

test("names that differ only in case, spacing, punctuation or width share a key", () => {
  expect(skillNameKey("Taobao Search And Negotiate")).toBe(skillNameKey("taobao-search-and-negotiate"));
  expect(skillNameKey("Daily  Standup")).toBe(skillNameKey("daily-standup"));
  expect(skillNameKey("ＤＡＩＬＹ standup")).toBe(skillNameKey("Daily Standup"));
  expect(skillNameKey("淘宝 比价/砍价")).toBe(skillNameKey("淘宝比价砍价"));
  expect(skillNameKey("淘宝比价")).not.toBe(skillNameKey("京东比价"));
  expect(skillNameKey("---")).toBe("");
});

test("findSkillByName ignores the skill being rewritten and empty keys", () => {
  const library = [skill("standup", "Daily standup"), skill("other", "Other")];
  expect(findSkillByName(library, "daily STANDUP")?.slug).toBe("standup");
  expect(findSkillByName(library, "daily standup", "id-standup")).toBeUndefined();
  expect(findSkillByName(library, "!!!")).toBeUndefined();
});

test("similar skills are matched in Latin and CJK text and unrelated ones are not", () => {
  const library = [
    skill("taobao", "淘宝搜索与砍价", "在淘宝上找产品、比价、砍价"),
    skill("standup", "Daily standup", "Use this when preparing the daily standup summary"),
    skill("amazon", "Amazon search", "Use this when searching Amazon for products and comparing prices"),
  ];
  expect(findSimilarSkills({ name: "淘宝找货比价砍价", description: "在淘宝上找产品、比价、砍价" }, library)).toEqual([
    { id: "taobao", name: "淘宝搜索与砍价" },
  ]);
  expect(findSimilarSkills({ name: "Standup summary", description: "Use this when preparing the daily standup summary" }, library)).toEqual([
    { id: "standup", name: "Daily standup" },
  ]);
  expect(findSimilarSkills({ name: "Quarterly tax filing", description: "Use this when filing taxes" }, library)).toEqual([]);
  expect(findSimilarSkills({ name: "Daily standup", description: "x" }, library, "id-standup")).toEqual([]);
});

test("duplicate groups keep the newest skill", () => {
  const groups = groupDuplicateSkills([
    skill("taobao-search-and-negotiate", "taobao-search-and-negotiate", "", "2026-12-01T00:00:00Z"),
    skill("taobao-search-and-negotiate-3", "Taobao search and negotiate", "", "2026-12-09T00:00:00Z"),
    skill("taobao-search-and-negotiate-2", "taobao search and negotiate", "", "2026-12-05T00:00:00Z"),
    skill("unique", "Unique"),
  ]);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.keep.slug).toBe("taobao-search-and-negotiate-3");
  expect(groups[0]!.remove.map((entry) => entry.slug)).toEqual(["taobao-search-and-negotiate-2", "taobao-search-and-negotiate"]);
});

test("saved skill catalog items carry id and name, other items keep the reference format", () => {
  expect(agentSkillItem("/w/standup/SKILL.md", "Use this", { id: "standup", name: 'Daily "standup"' })).toBe(
    '<agent_skill fullPath="/w/standup/SKILL.md" id="standup" name="Daily &quot;standup&quot;">Use this</agent_skill>'
  );
  expect(agentSkillItem("/w/standup/SKILL.md", "", { id: "standup", name: "Daily" })).toBe('<agent_skill fullPath="/w/standup/SKILL.md" id="standup" name="Daily" />');
  expect(agentSkillItem("/w/x/SKILL.md", "Use this")).toBe('<agent_skill fullPath="/w/x/SKILL.md">Use this</agent_skill>');
});
