import { expect, test } from "bun:test";
import { RuntimeTools } from "../src/runtime/tools";
import type { ActiveTurn } from "../src/runtime/types";

test("memory curation tools appear only for full parent and routine turns", () => {
  const runtime = new RuntimeTools({} as never, "http://unused.invalid", "test", "/tmp", "/tmp");
  const base = { runtimeProfile: "agent", pluginNamespaces: [] };
  const catalog = (overrides: Record<string, unknown>) => {
    const active = { ...base, ...overrides } as unknown as ActiveTurn;
    return (runtime as any).dynamicCatalog(active).flatMap((namespace: any) => namespace.tools.map((tool: any) => tool.name));
  };
  for (const name of ["ListMemory", "RetireMemory"]) {
    expect(catalog({})).toContain(name);
    expect(catalog({ requestSource: "automation" })).toContain(name);
    expect(catalog({ runtimeProfile: "subagent", subagentType: "executor" })).not.toContain(name);
    expect(catalog({ accessMode: "readonly_strict" })).not.toContain(name);
    expect(catalog({ accessMode: "research_readonly" })).not.toContain(name);
  }
});
