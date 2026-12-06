export const identityDraftConflict = (draft: string | null, base: string, current: string) =>
  draft !== null && draft !== current && base !== current;
