import type { PluginCatalogSetupFieldView } from "@outcomego/contracts";

/**
 * Collects setup values for a token plugin that also declares other fields (such as an MCP URL)
 * so the token is saved together with them. Returns null for a token-only setup.
 */
export function tokenSetupValues(
  fields: readonly PluginCatalogSetupFieldView[],
  inputs: Record<string, string>
): Record<string, string> | null {
  if (!fields.some((field) => field.key !== "token")) return null;
  return Object.fromEntries(
    fields
      .filter((field) =>
        field.key === "token"
          ? Boolean(inputs[field.key]?.trim())
          : field.preserveWhitespace
            ? Boolean(inputs[field.key])
            : Boolean(inputs[field.key]?.trim())
      )
      .map((field) => [
        field.key,
        field.key === "token"
          ? inputs[field.key]!.trim()
          : field.secret || field.preserveWhitespace
            ? inputs[field.key]!
            : inputs[field.key]!.trim(),
      ])
  );
}
