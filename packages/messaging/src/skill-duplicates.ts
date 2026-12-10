/** Duplicate detection for the shared saved-skill library: exact-name guard and a soft similarity hint. */

export interface SkillIdentity {
  id: string;
  slug: string;
  name: string;
}

export interface SimilarSkill {
  id: string;
  name: string;
}

/**
 * Names that differ only in case, spacing, punctuation or width are the same skill.
 * Unicode letters are kept so names without Latin letters still compare correctly.
 */
export const skillNameKey = (name: string): string =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Raised when a new skill would reuse the name of a skill that already exists. */
export class DuplicateSkillError extends Error {
  readonly existing: SkillIdentity;
  constructor(existing: SkillIdentity) {
    super(`A skill named "${existing.name}" already exists (id ${existing.slug})`);
    this.name = "DuplicateSkillError";
    this.existing = existing;
  }
}

export const findSkillByName = <T extends SkillIdentity>(
  skills: readonly T[],
  name: string,
  excludeId?: string
): T | undefined => {
  const key = skillNameKey(name);
  if (!key) return undefined;
  return skills.find((skill) => skill.id !== excludeId && skillNameKey(skill.name) === key);
};

// Words that open nearly every skill description and say nothing about the task.
const STOP_WORDS = new Set([
  "use", "this", "when", "the", "a", "an", "to", "for", "and", "or", "of", "in", "on", "with", "is", "are", "user", "users", "asks", "ask", "skill", "workflow",
]);
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}]+/gu;
const CJK_CHAR = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Latin words, plus character bigrams for CJK text, which has no word separators. */
export const skillTokens = (text: string): Set<string> => {
  const tokens = new Set<string>();
  for (const run of text.normalize("NFKC").toLowerCase().match(CJK_RUN) ?? []) {
    if (CJK_CHAR.test(run)) {
      const chars = [...run];
      if (chars.length === 1) tokens.add(chars[0]!);
      for (let index = 0; index + 1 < chars.length; index += 1) tokens.add(chars[index]! + chars[index + 1]!);
    } else if (!STOP_WORDS.has(run)) {
      tokens.add(run);
    }
  }
  return tokens;
};

const jaccard = (left: Set<string>, right: Set<string>): number => {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
};

export const SIMILAR_SKILL_THRESHOLD = 0.5;
const MAX_SIMILAR = 3;

/** Existing skills that look like the same task as the candidate, most similar first. */
export const findSimilarSkills = (
  candidate: { name: string; description: string },
  others: readonly (SkillIdentity & { description: string })[],
  excludeId?: string
): SimilarSkill[] => {
  const candidateName = skillTokens(candidate.name);
  const candidateAll = skillTokens(`${candidate.name} ${candidate.description}`);
  return others
    .filter((skill) => skill.id !== excludeId)
    .map((skill) => ({
      skill,
      score: Math.max(
        jaccard(candidateAll, skillTokens(`${skill.name} ${skill.description}`)),
        jaccard(candidateName, skillTokens(skill.name))
      ),
    }))
    .filter((entry) => entry.score >= SIMILAR_SKILL_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SIMILAR)
    .map(({ skill }) => ({ id: skill.slug, name: skill.name }));
};

export interface DuplicateSkillGroup<T> {
  /** The newest skill of the group, which stays. */
  keep: T;
  /** Older skills with the same name key. */
  remove: T[];
}

/** Groups saved skills whose names are the same after normalisation; the most recently updated one is kept. */
export const groupDuplicateSkills = <T extends SkillIdentity & { updatedAt: Date }>(skills: readonly T[]): DuplicateSkillGroup<T>[] => {
  const byKey = new Map<string, T[]>();
  for (const skill of skills) {
    const key = skillNameKey(skill.name);
    if (key) byKey.set(key, [...(byKey.get(key) ?? []), skill]);
  }
  return [...byKey.values()]
    .filter((group) => group.length > 1)
    .map((group) => {
      const [keep, ...remove] = [...group].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.slug.localeCompare(b.slug));
      return { keep: keep!, remove };
    });
};
