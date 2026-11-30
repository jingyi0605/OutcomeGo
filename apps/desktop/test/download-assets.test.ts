import { describe, expect, test } from "bun:test";
import { isTrustedAssetDownloadUrl } from "../src/main/download-assets";

const assetId = "a".repeat(64);
const outcomeId = "11111111-1111-4111-8111-111111111111";
const outputId = "22222222-2222-4222-8222-222222222222";

describe("native asset download URL validation", () => {
  test("accepts the selected remote server and its path prefix", () => {
    expect(
      isTrustedAssetDownloadUrl(
        `https://files.example.test/team/api/v0/assets/${assetId}?name=report.docx&download=1`,
        ["https://files.example.test/team"]
      )
    ).toBe(true);
  });

  test("rejects another origin, path, or asset identifier", () => {
    const trusted = ["https://files.example.test/team"];
    expect(
      isTrustedAssetDownloadUrl(
        `https://other.example.test/team/api/v0/assets/${assetId}?download=1`,
        trusted
      )
    ).toBe(false);
    expect(
      isTrustedAssetDownloadUrl(
        `https://files.example.test/api/v0/assets/${assetId}?download=1`,
        trusted
      )
    ).toBe(false);
    expect(isTrustedAssetDownloadUrl(`https://files.example.test/else/api/v0/assets/${assetId}`, trusted)).toBe(false);
    expect(
      isTrustedAssetDownloadUrl(
        "https://files.example.test/team/api/v0/assets/not-an-asset?download=1",
        trusted
      )
    ).toBe(false);
  });

  test("accepts only the same-origin output file route and its download query", () => {
    const trusted = ["https://files.example.test/team"];
    const output = `https://files.example.test/team/api/v0/outcomes/${outcomeId}/outputs/${outputId}/file`;
    expect(isTrustedAssetDownloadUrl(output, trusted)).toBe(true);
    expect(isTrustedAssetDownloadUrl(`${output}?download=1`, trusted)).toBe(true);
    for (const value of [
      `${output}?name=report.zip`,
      `${output}?download=0`,
      `${output}?`,
      `${output}?download=1&download=1`,
      `${output}?download=%31`,
      `${output}?Download=1`,
      `${output}#`,
      `${output}?download=1#fragment`,
      `${output}/extra`,
      output.replace("/team/", "/else/"),
      output.replace("/team/", "/team-staging/"),
      output.replace("/team/", "/team/../team/"),
      output.replace("/team/", "/team/%2E%2e/team/"),
      output.replace("/outputs/", "/./outputs/"),
      output.replace("/outputs/", "\\outputs/"),
      output.replace("/outputs/", "/OUTPUTS/"),
      output.replace("files.example.test", "user@files.example.test"),
      output.replace("files.example.test", "@files.example.test"),
      output.replace(outputId, "not-an-output"),
      output.replace("files.example.test", "other.example.test"),
    ]) {
      expect(isTrustedAssetDownloadUrl(value, trusted)).toBe(false);
    }
  });
});
