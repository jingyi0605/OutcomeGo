import { diffArrays } from "diff";

export type IdentityDiffLine = { kind: "added" | "removed" | "unchanged"; text: string };

export function diffIdentity(before: string, after: string): IdentityDiffLine[] {
  const lines = (value: string) => value === "" ? [] : value.split(/\r?\n/);
  const previous = lines(before);
  const current = lines(after);
  const changes = diffArrays(previous, current);
  return changes.flatMap((change) => change.value.map((text): IdentityDiffLine => ({
    kind: change.added ? "added" : change.removed ? "removed" : "unchanged", text,
  })));
}

export const identityDraftConflict = (draft: string | null, base: string, current: string) =>
  draft !== null && draft !== current && base !== current;
