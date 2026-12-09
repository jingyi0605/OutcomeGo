import { expect, test } from "bun:test";
import type { PluginCatalogSetupFieldView } from "@outcomego/contracts";
import { tokenSetupValues } from "../src/renderer/lib/plugin-setup-values";

test("token setups with extra fields save the token together with those fields", () => {
  const urlAndToken: PluginCatalogSetupFieldView[] = [
    { key: "mcpUrl", label: "MCP URL", format: "mcp-url", required: true, secret: false },
    { key: "token", label: "Access token", required: true, secret: true },
  ];
  expect(
    tokenSetupValues(urlAndToken, {
      mcpUrl: " https://home.example.com/api/mcp ",
      token: " abc \n",
    })
  ).toEqual({
    mcpUrl: "https://home.example.com/api/mcp",
    token: "abc",
  });
  expect(tokenSetupValues([urlAndToken[1]!], { token: "abc" })).toBeNull();
});

test("token setups preserve whitespace in non-token secret or preserveWhitespace fields", () => {
  const fields: PluginCatalogSetupFieldView[] = [
    { key: "token", label: "Access token", required: true, secret: true },
    { key: "note", label: "Note", required: false, secret: false, preserveWhitespace: true },
    { key: "extraSecret", label: "Extra secret", required: false, secret: true },
  ];
  expect(
    tokenSetupValues(fields, {
      token: " tok ",
      note: " keep spaces ",
      extraSecret: " sec ",
    })
  ).toEqual({
    token: "tok",
    note: " keep spaces ",
    extraSecret: " sec ",
  });
});
