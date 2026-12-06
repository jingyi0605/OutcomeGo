export const BOT_IDENTITY_MAX_LENGTH = 20_000;
export const IDENTITY_UPDATED_FALLBACK = "Identity updated";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface IdentityChangedEvent {
  readonly type: "identity-changed";
  readonly revisionId: string;
  readonly previousRevisionId: string | null;
  readonly source: "bot";
  readonly length: number;
}

export function parseIdentityChangedEvent(input: unknown): IdentityChangedEvent | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const candidate = input as Record<string, unknown>;
  if (
    candidate.type !== "identity-changed" ||
    typeof candidate.revisionId !== "string" ||
    !UUID.test(candidate.revisionId) ||
    !(candidate.previousRevisionId === null ||
      (typeof candidate.previousRevisionId === "string" && UUID.test(candidate.previousRevisionId))) ||
    candidate.source !== "bot" ||
    typeof candidate.length !== "number" ||
    !Number.isInteger(candidate.length) ||
    candidate.length < 0
  ) {
    return null;
  }
  return {
    type: "identity-changed",
    revisionId: candidate.revisionId,
    previousRevisionId: candidate.previousRevisionId,
    source: "bot",
    length: candidate.length,
  };
}
