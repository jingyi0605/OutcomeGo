import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SiYuanClient, type Fetcher } from "../client";
import { callTool, listToolDefinitions, tools } from "../server";
import { MAX_ASSET_UPLOAD_BYTES } from "../tools-assets";

interface RecordedCall {
  endpoint: string;
  body: unknown;
  form?: FormData;
}

function createMockClient(
  handler: (endpoint: string, body: unknown, form?: FormData) => unknown,
  envOverrides: Record<string, string | undefined> = {}
) {
  const calls: RecordedCall[] = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = new URL(String(input));
    const endpoint = url.pathname;
    let body: unknown = undefined;
    let form: FormData | undefined = undefined;
    if (init?.body instanceof FormData) {
      form = init.body;
    } else if (typeof init?.body === "string") {
      body = JSON.parse(init.body);
    }
    calls.push({ endpoint, body, form });
    const result = await handler(endpoint, body, form);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify({ code: 0, msg: "", data: result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const client = new SiYuanClient({
    env: {
      SIYUAN_BASE_URL: "http://127.0.0.1:6806",
      SIYUAN_API_TOKEN: "test-token-secret",
      ...envOverrides,
    },
    fetcher,
  });

  return { client, calls };
}

function parseResult(result: { isError?: boolean; content: Array<{ type: string; text: string }> }) {
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("SiYuan MCP tool catalog invariants", () => {
  test("registers exactly 40 unique tools with strict risk annotations and closed schemas", () => {
    const defs = listToolDefinitions();
    expect(defs).toHaveLength(40);
    expect(new Set(defs.map((t) => t.name)).size).toBe(40);

    const readTools = defs.filter(
      (t) => t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false
    );
    const writeTools = defs.filter(
      (t) => t.annotations.readOnlyHint === false && t.annotations.destructiveHint === false
    );
    const destructiveTools = defs.filter(
      (t) => t.annotations.readOnlyHint === false && t.annotations.destructiveHint === true
    );

    expect(readTools).toHaveLength(17);
    expect(writeTools).toHaveLength(18);
    expect(destructiveTools.map((t) => t.name).sort()).toEqual([
      "delete_block",
      "remove_attribute_view_items",
      "remove_doc",
      "remove_notebook",
      "remove_unused_asset",
    ]);

    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.annotations.openWorldHint).toBe(true);
    }
  });

  test("returns structured error for unknown tools and schema validation failures", async () => {
    const { client } = createMockClient(() => null);
    const unknown = await callTool("nonexistent_tool", {}, client);
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]!.text).toContain("Unknown tool");

    const invalid = await callTool("create_doc", { path: "/A", extra: 1 }, client);
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]!.text).toContain("Invalid tool arguments");
  });
});

describe("System & Notebook tools (6)", () => {
  test("get_system_info, list_notebooks, get_notebook_conf, create_notebook, manage_notebook, remove_notebook", async () => {
    const { client, calls } = createMockClient((endpoint, body) => {
      switch (endpoint) {
        case "/api/system/version":
          return "3.1.14";
        case "/api/system/currentTime":
          return 1733644800000;
        case "/api/notebook/lsNotebooks":
          return {
            notebooks: [
              { id: "nb-1", name: "Open", icon: "1f4d4", sort: 0, closed: false },
              { id: "nb-2", name: "Closed", icon: "1f4d5", sort: 1, closed: true },
            ],
          };
        case "/api/notebook/getNotebookConf":
          return { box: "nb-1", name: "Open", conf: { dailyNoteSavePath: "/daily/{{now}}" } };
        case "/api/notebook/createNotebook":
          return { notebook: { id: "nb-3", name: (body as any).name, closed: false } };
        default:
          return null;
      }
    });

    const sys = parseResult(await callTool("get_system_info", {}, client));
    expect(sys.version).toBe("3.1.14");
    expect(sys.baseUrl).toBe("http://127.0.0.1:6806");
    expect(sys.currentTimeIso).toBe(new Date(1733644800000).toISOString());

    const allNbs = parseResult(await callTool("list_notebooks", {}, client));
    expect(allNbs.notebooks).toHaveLength(2);
    const openNbs = parseResult(await callTool("list_notebooks", { includeClosed: false }, client));
    expect(openNbs.notebooks).toHaveLength(1);
    expect(openNbs.notebooks[0].id).toBe("nb-1");

    const conf = parseResult(await callTool("get_notebook_conf", { notebook: "nb-1" }, client));
    expect(conf.conf.dailyNoteSavePath).toBe("/daily/{{now}}");

    const created = parseResult(await callTool("create_notebook", { name: "Research" }, client));
    expect(created.notebook.id).toBe("nb-3");

    expect(parseResult(await callTool("manage_notebook", { notebook: "nb-1", action: "open" }, client)).ok).toBe(true);
    expect(parseResult(await callTool("manage_notebook", { notebook: "nb-1", action: "close" }, client)).ok).toBe(true);
    expect(
      parseResult(await callTool("manage_notebook", { notebook: "nb-1", action: "rename", name: "Work" }, client)).name
    ).toBe("Work");
    expect(
      parseResult(
        await callTool("manage_notebook", { notebook: "nb-1", action: "set_conf", conf: { sortMode: 1 } }, client)
      ).ok
    ).toBe(true);

    const badRename = await callTool("manage_notebook", { notebook: "nb-1", action: "rename" }, client);
    expect(badRename.isError).toBe(true);

    const removed = parseResult(await callTool("remove_notebook", { notebook: "nb-2" }, client));
    expect(removed).toEqual({ notebook: "nb-2", removed: true });
    expect(calls.map((c) => c.endpoint)).toContain("/api/notebook/removeNotebook");
  });
});

describe("Documents & Daily Notes tools (9)", () => {
  test("list_docs, resolve_doc_path, get_doc_markdown chunking, create_doc with default notebook & tags, rename, move, remove", async () => {
    const { client, calls } = createMockClient(
      (endpoint) => {
        switch (endpoint) {
          case "/api/filetree/listDocsByPath":
            return { box: "nb-default", path: "/", files: [{ id: "doc-1", name: "Note.sy" }] };
          case "/api/filetree/getHPathByID":
            return "/Projects/Plan";
          case "/api/filetree/getPathByID":
            return { notebook: "nb-default", path: "/20261208-doc1.sy" };
          case "/api/filetree/getIDsByHPath":
            return ["doc-1"];
          case "/api/export/exportMdContent":
            return { hPath: "/Projects/Plan", content: "0123456789ABCDEF" };
          case "/api/filetree/createDocWithMd":
            return "doc-new-1";
          default:
            return null;
        }
      },
      { SIYUAN_DEFAULT_NOTEBOOK: "nb-default" }
    );

    const listed = parseResult(await callTool("list_docs", { notebook: "nb-default" }, client));
    expect(listed.files).toHaveLength(1);

    const byId = parseResult(await callTool("resolve_doc_path", { id: "doc-1" }, client));
    expect(byId).toEqual({ id: "doc-1", hPath: "/Projects/Plan", path: "/20261208-doc1.sy", notebook: "nb-default" });

    const byHPath = parseResult(
      await callTool("resolve_doc_path", { hPath: "/Projects/Plan" }, client)
    );
    expect(byHPath).toEqual({ notebook: "nb-default", hPath: "/Projects/Plan", ids: ["doc-1"] });

    const invalidResolve = await callTool("resolve_doc_path", {}, client);
    expect(invalidResolve.isError).toBe(true);

    const chunk1 = parseResult(
      await callTool("get_doc_markdown", { id: "doc-1", offset: 0, maxChars: 6 }, client)
    );
    expect(chunk1).toEqual({
      id: "doc-1",
      hPath: "/Projects/Plan",
      content: "012345",
      totalChars: 16,
      offset: 0,
      truncated: true,
      nextOffset: 6,
    });

    const chunk2 = parseResult(
      await callTool("get_doc_markdown", { id: "doc-1", offset: 6, maxChars: 20 }, client)
    );
    expect(chunk2.truncated).toBe(false);
    expect(chunk2.nextOffset).toBeUndefined();
    expect(chunk2.content).toBe("6789ABCDEF");

    const created = parseResult(
      await callTool("create_doc", { path: "/Projects/New", markdown: "# Hi", tags: ["work", "plan"] }, client)
    );
    expect(created).toEqual({ id: "doc-new-1", notebook: "nb-default", path: "/Projects/New", tags: ["work", "plan"] });
    const attrCall = calls.find((c) => c.endpoint === "/api/attr/setBlockAttrs");
    expect(attrCall?.body).toEqual({ id: "doc-new-1", attrs: { tags: "work,plan" } });

    expect(parseResult(await callTool("rename_doc", { id: "doc-new-1", title: "Renamed" }, client))).toEqual({
      id: "doc-new-1",
      title: "Renamed",
      renamed: true,
    });

    parseResult(await callTool("move_docs", { fromIds: ["doc-new-1"], toId: "nb-2" }, client));
    expect(calls.at(-1)?.body).toEqual({ fromIDs: ["doc-new-1"], toID: "nb-2" });

    expect(parseResult(await callTool("remove_doc", { id: "doc-new-1" }, client))).toEqual({
      id: "doc-new-1",
      removed: true,
    });
  });

  test("get_daily_note and create_or_append_daily_note handle fallback, 404 hint, append & prepend", async () => {
    const { client, calls } = createMockClient(
      (endpoint) => {
        if (endpoint === "/api/filetree/getDailyNoteInfo") {
          return { id: "dn-1", hPath: "/daily/2026-12-08", title: "2026-12-08", existed: true };
        }
        if (endpoint === "/api/filetree/createDailyNote") {
          return { id: "dn-1" };
        }
        if (endpoint === "/api/block/appendBlock" || endpoint === "/api/block/prependBlock") {
          return [{ doOperations: [{ id: "blk-new-1", action: "insert" }] }];
        }
        return null;
      },
      { SIYUAN_DEFAULT_NOTEBOOK: "nb-daily" }
    );

    const info = parseResult(await callTool("get_daily_note", { date: "2026-12-08" }, client));
    expect(info).toEqual({
      notebook: "nb-daily",
      date: "2026-12-08",
      id: "dn-1",
      hPath: "/daily/2026-12-08",
      title: "2026-12-08",
      existed: true,
    });

    const appended = parseResult(
      await callTool("create_or_append_daily_note", { markdown: "- Task A" }, client)
    );
    expect(appended).toEqual({
      id: "dn-1",
      notebook: "nb-daily",
      appended: true,
      blockIds: ["blk-new-1"],
    });
    expect(calls.at(-1)?.endpoint).toBe("/api/block/appendBlock");

    parseResult(
      await callTool("create_or_append_daily_note", { markdown: "- Top", position: "prepend" }, client)
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/block/prependBlock");

    const { client: oldClient } = createMockClient(
      () => new Response(JSON.stringify({ code: 404, msg: "404 page not found" }), { status: 404 }),
      { SIYUAN_DEFAULT_NOTEBOOK: "nb-daily" }
    );
    const oldErr = await callTool("get_daily_note", {}, oldClient);
    expect(oldErr.isError).toBe(true);
    expect(oldErr.content[0]!.text).toContain("Upgrade SiYuan Note");
  });
});

describe("Block tools (9)", () => {
  test("all 9 block tools validate anchors, paginate children, and map endpoints", async () => {
    const { client, calls } = createMockClient((endpoint) => {
      switch (endpoint) {
        case "/api/block/getBlockKramdown":
          return { id: "b-1", kramdown: "Hello {: id=\"b-1\"}" };
        case "/api/block/getBlockInfo":
          return { rootID: "doc-1", box: "nb-1", hPath: "/Doc" };
        case "/api/block/getChildBlocks":
          return [
            { id: "c-1", type: "p", content: "one" },
            { id: "c-2", type: "p", content: "two" },
            { id: "c-3", type: "p", content: "three" },
          ];
        case "/api/block/insertBlock":
        case "/api/block/appendBlock":
        case "/api/block/prependBlock":
        case "/api/block/updateBlock":
          return [{ doOperations: [{ id: "b-new", action: "insert" }] }];
        default:
          return null;
      }
    });

    const got = parseResult(await callTool("get_block", { id: "b-1" }, client));
    expect(got.kramdown).toContain("Hello");
    expect(got.info.rootID).toBe("doc-1");

    const children = parseResult(await callTool("get_child_blocks", { id: "doc-1", limit: 2, offset: 1 }, client));
    expect(children).toEqual({
      id: "doc-1",
      total: 3,
      offset: 1,
      truncated: false,
      blocks: [
        { id: "c-2", type: "p", content: "two" },
        { id: "c-3", type: "p", content: "three" },
      ],
    });

    const badInsert = await callTool("insert_block", { data: "hello" }, client);
    expect(badInsert.isError).toBe(true);

    const ins = parseResult(await callTool("insert_block", { data: "hi", previousId: "b-1" }, client));
    expect(ins.blockIds).toEqual(["b-new"]);
    expect(parseResult(await callTool("append_block", { parentId: "doc-1", data: "a" }, client)).blockIds).toEqual(["b-new"]);
    expect(parseResult(await callTool("prepend_block", { parentId: "doc-1", data: "p" }, client)).blockIds).toEqual(["b-new"]);
    expect(parseResult(await callTool("update_block", { id: "b-1", data: "u" }, client)).id).toBe("b-1");

    const badMove = await callTool("move_block", { id: "b-1" }, client);
    expect(badMove.isError).toBe(true);
    expect(parseResult(await callTool("move_block", { id: "b-1", parentId: "doc-2" }, client)).moved).toBe(true);

    expect(parseResult(await callTool("set_block_fold", { id: "b-1", folded: true }, client)).folded).toBe(true);
    expect(calls.at(-1)?.endpoint).toBe("/api/block/foldBlock");
    expect(parseResult(await callTool("set_block_fold", { id: "b-1", folded: false }, client)).folded).toBe(false);
    expect(calls.at(-1)?.endpoint).toBe("/api/block/unfoldBlock");

    expect(parseResult(await callTool("delete_block", { id: "b-1" }, client))).toEqual({ id: "b-1", deleted: true });
  });
});

describe("Search, SQL, Tags, Backlinks & Attributes tools (6)", () => {
  test("search_blocks, query_sql, list_tags, get_backlinks, get_block_attrs, set_block_attrs", async () => {
    const { client, calls } = createMockClient((endpoint) => {
      switch (endpoint) {
        case "/api/search/fullTextSearchBlock":
          return { blocks: [{ id: "b-1" }], matchedBlockCount: 1, matchedRootCount: 1, pageCount: 1 };
        case "/api/query/sql":
          return [{ id: "b-1", content: "Match" }];
        case "/api/tag/getTag":
          return [{ name: "project", count: 3 }];
        case "/api/ref/getBacklink2":
          return { box: "nb-1", backlinks: [{ blockID: "b-2" }], backmentions: [], linkRefsCount: 1, linkMentionsCount: 0 };
        case "/api/attr/getBlockAttrs":
          return { "custom-status": "active" };
        default:
          return null;
      }
    });

    const searched = parseResult(
      await callTool("search_blocks", { query: "roadmap", notebook: "nb-1", page: 1, pageSize: 10 }, client)
    );
    expect(searched.matchedBlockCount).toBe(1);
    expect((calls.at(-1)?.body as any).paths).toEqual(["/nb-1"]);

    const sqlBlocked = await callTool("query_sql", { stmt: "DELETE FROM blocks" }, client);
    expect(sqlBlocked.isError).toBe(true);

    const sqlOk = parseResult(await callTool("query_sql", { stmt: "SELECT id FROM blocks", maxRows: 25 }, client));
    expect(sqlOk.executedStmt).toBe("SELECT id FROM blocks LIMIT 25");
    expect(sqlOk.rowCount).toBe(1);

    expect(parseResult(await callTool("list_tags", { keyword: "pro" }, client)).tags).toHaveLength(1);
    const bl = parseResult(await callTool("get_backlinks", { id: "doc-1", keyword: "ref" }, client));
    expect(bl.linkRefsCount).toBe(1);
    expect((calls.at(-1)?.body as any).k).toBe("ref");

    expect(parseResult(await callTool("get_block_attrs", { id: "doc-1" }, client)).attrs["custom-status"]).toBe("active");
    expect(
      parseResult(await callTool("set_block_attrs", { id: "doc-1", attrs: { "custom-status": "done" } }, client)).updated
    ).toBe(true);
  });
});

describe("Attribute View tools (6)", () => {
  test("search_attribute_views, get_attribute_view, add_attribute_view_rows, set_attribute_view_cells, add_attribute_view_column, remove_attribute_view_items", async () => {
    const { client, calls } = createMockClient((endpoint) => {
      switch (endpoint) {
        case "/api/av/searchAttributeView":
          return { results: [{ avID: "av-1", avName: "Tasks" }] };
        case "/api/av/getAttributeView":
          return { av: { id: "av-1", name: "Tasks", views: [{ id: "v-1", name: "Table" }] } };
        case "/api/av/renderAttributeView":
          return {
            id: "av-1",
            name: "Tasks",
            viewID: "v-1",
            views: [{ id: "v-1", name: "Table", type: "table" }],
            view: {
              id: "v-1",
              columns: [{ id: "k-1", name: "Status", type: "select", options: [{ name: "Done" }] }],
              rows: [{ id: "r-1", blockID: "b-1", cells: [{ value: { id: "val-1", keyID: "k-1", type: "select", mSelect: [{ content: "Done" }] } }] }],
              rowCount: 1,
            },
          };
        default:
          return { ok: true };
      }
    });

    expect(parseResult(await callTool("search_attribute_views", { keyword: "Task" }, client)).results).toHaveLength(1);

    const av = parseResult(await callTool("get_attribute_view", { avId: "av-1" }, client));
    expect(av.name).toBe("Tasks");
    expect(av.columns[0].id).toBe("k-1");
    expect(av.rows[0].cells[0].keyId).toBe("k-1");
    expect(av.total).toBe(1);

    parseResult(
      await callTool("add_attribute_view_rows", { avId: "av-1", mode: "bind_blocks", srcs: [{ id: "b-2" }] }, client)
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/addAttributeViewBlocks");

    parseResult(
      await callTool(
        "add_attribute_view_rows",
        { avId: "av-1", mode: "detached_rows", rowsValues: [[{ keyID: "k-1", text: { content: "A" } }]] },
        client
      )
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/appendAttributeViewDetachedBlocksWithValues");

    parseResult(
      await callTool(
        "set_attribute_view_cells",
        { avId: "av-1", cells: [{ keyId: "k-1", itemId: "r-1", value: { text: { content: "Hi" } } }] },
        client
      )
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/setAttributeViewBlockAttr");

    parseResult(
      await callTool(
        "set_attribute_view_cells",
        {
          avId: "av-1",
          cells: [
            { keyId: "k-1", rowId: "r-1", value: { text: { content: "1" } } },
            { keyId: "k-2", rowId: "r-1", value: { checkbox: { checked: true } } },
          ],
        },
        client
      )
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/batchSetAttributeViewBlockAttrs");

    const col = parseResult(
      await callTool("add_attribute_view_column", { avId: "av-1", keyName: "Priority", keyType: "select" }, client)
    );
    expect(col.keyId).toMatch(/^\d{14}-[a-z0-9]{7}$/);

    parseResult(
      await callTool("remove_attribute_view_items", { avId: "av-1", target: "rows", srcIds: ["r-1"] }, client)
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/removeAttributeViewBlocks");

    parseResult(
      await callTool("remove_attribute_view_items", { avId: "av-1", target: "column", keyId: "k-1" }, client)
    );
    expect(calls.at(-1)?.endpoint).toBe("/api/av/removeAttributeViewKey");
  });
});

describe("Asset tools (4)", () => {
  test("upload_asset supports filePath & contentBase64 and rejects invalid/oversized payloads", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "siyuan-asset-"));
    try {
      const localFile = join(tempDir, "diagram.png");
      await writeFile(localFile, Buffer.from("fake-png-bytes"));

      const { client, calls } = createMockClient((endpoint) => {
        if (endpoint === "/api/asset/upload") {
          return { errFiles: [], succMap: { "diagram.png": "assets/diagram-20261208.png" } };
        }
        return null;
      });

      const fromPath = parseResult(
        await callTool("upload_asset", { filePath: localFile, docId: "doc-1" }, client)
      );
      expect(fromPath.succMap["diagram.png"]).toBe("assets/diagram-20261208.png");
      expect(calls.at(-1)?.form?.get("id")).toBe("doc-1");
      expect(calls.at(-1)?.form?.get("assetsDirPath")).toBe("/assets/");

      const fromBase64 = parseResult(
        await callTool(
          "upload_asset",
          {
            contentBase64: Buffer.from("hello-chart").toString("base64"),
            fileName: "chart.svg",
          },
          client
        )
      );
      expect(fromBase64.errFiles).toEqual([]);

      const conflict = await callTool(
        "upload_asset",
        { filePath: localFile, contentBase64: "YQ==", fileName: "a.txt" },
        client
      );
      expect(conflict.isError).toBe(true);

      const missingFile = await callTool("upload_asset", { filePath: join(tempDir, "nope.png") }, client);
      expect(missingFile.isError).toBe(true);

      const oversizedBase64 = Buffer.alloc(MAX_ASSET_UPLOAD_BYTES + 1, 65).toString("base64");
      const tooBig = await callTool(
        "upload_asset",
        { contentBase64: oversizedBase64, fileName: "huge.bin" },
        client
      );
      expect(tooBig.isError).toBe(true);
      expect(tooBig.content[0]!.text).toContain("25 MB");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("list_assets, rename_asset, and remove_unused_asset", async () => {
    const { client, calls } = createMockClient((endpoint) => {
      switch (endpoint) {
        case "/api/asset/getDocAssets":
          return ["assets/a.pdf", "assets/b.png"];
        case "/api/asset/getDocImageAssets":
          return ["assets/b.png"];
        case "/api/asset/getUnusedAssets":
          return { unusedAssets: ["assets/old.png", "assets/temp.jpg"] };
        case "/api/asset/statAsset":
          return { path: "assets/b.png", size: 1234 };
        case "/api/asset/renameAsset":
          return { newPath: "assets/renamed.png" };
        default:
          return null;
      }
    });

    const docAssets = parseResult(
      await callTool("list_assets", { scope: "doc", docId: "doc-1", keyword: ".png" }, client)
    );
    expect(docAssets.assets).toEqual(["assets/b.png"]);

    const images = parseResult(await callTool("list_assets", { scope: "doc_images", docId: "doc-1" }, client));
    expect(images.assets).toEqual(["assets/b.png"]);

    const unused = parseResult(await callTool("list_assets", { scope: "unused", limit: 1 }, client));
    expect(unused).toEqual({ scope: "unused", total: 2, truncated: true, assets: ["assets/old.png"] });

    const stat = parseResult(await callTool("list_assets", { scope: "stat", assetPath: "assets/b.png" }, client));
    expect(stat.stat.size).toBe(1234);

    const renamed = parseResult(
      await callTool("rename_asset", { oldPath: "assets/b.png", newName: "renamed.png" }, client)
    );
    expect(renamed.newPath).toBe("assets/renamed.png");

    const removed = parseResult(await callTool("remove_unused_asset", { path: "assets/old.png" }, client));
    expect(removed).toEqual({ path: "assets/old.png", removed: true });
    expect(calls.at(-1)?.endpoint).toBe("/api/asset/removeUnusedAsset");
  });
});

describe("MCP stdio lifecycle without configuration", () => {
  test("lists all 40 tools even when env vars are unset, and fails cleanly on tool call", async () => {
    const serverPath = resolve(import.meta.dir, "../server.ts");
    const transport = new StdioClientTransport({
      command: "bun",
      args: [serverPath],
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
      },
    });
    const mcpClient = new Client({ name: "siyuan-test-client", version: "0.1.0" });

    try {
      await mcpClient.connect(transport);
      const listed = await mcpClient.listTools();
      expect(listed.tools).toHaveLength(40);

      const result = await mcpClient.callTool({ name: "get_system_info", arguments: {} });
      expect(result.isError).toBe(true);
      const firstText = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      expect(firstText).toContain("SIYUAN_BASE_URL");
    } finally {
      await mcpClient.close();
    }
  });
});
