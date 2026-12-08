import { describe, expect, test } from "bun:test";
import { SiYuanError } from "../client";
import { guardReadOnlySql } from "../sql-guard";

describe("guardReadOnlySql", () => {
  test("accepts SELECT and WITH queries and appends default LIMIT when missing", () => {
    expect(guardReadOnlySql("SELECT id, content FROM blocks WHERE type = 'd'")).toBe(
      "SELECT id, content FROM blocks WHERE type = 'd' LIMIT 100"
    );

    expect(
      guardReadOnlySql("WITH cte AS (SELECT id FROM blocks LIMIT 5) SELECT * FROM cte", 50)
    ).toBe("WITH cte AS (SELECT id FROM blocks LIMIT 5) SELECT * FROM cte LIMIT 50");
  });

  test("strips a single trailing semicolon before appending LIMIT", () => {
    expect(guardReadOnlySql("SELECT * FROM blocks;")).toBe("SELECT * FROM blocks LIMIT 100");
  });

  test("preserves smaller explicit LIMIT and clamps larger LIMIT", () => {
    expect(guardReadOnlySql("SELECT * FROM blocks LIMIT 15", 100)).toBe(
      "SELECT * FROM blocks LIMIT 15"
    );
    expect(guardReadOnlySql("SELECT * FROM blocks LIMIT 999", 100)).toBe(
      "SELECT * FROM blocks LIMIT 100"
    );
    expect(guardReadOnlySql("SELECT * FROM blocks LIMIT 20, 800", 100)).toBe(
      "SELECT * FROM blocks LIMIT 20, 100"
    );
    expect(guardReadOnlySql("SELECT * FROM blocks LIMIT 250 OFFSET 10", 100)).toBe(
      "SELECT * FROM blocks LIMIT 100 OFFSET 10"
    );
  });

  test("allows write keywords inside quoted string literals", () => {
    expect(guardReadOnlySql("SELECT id FROM blocks WHERE content LIKE '%DELETE FROM%'")).toBe(
      "SELECT id FROM blocks WHERE content LIKE '%DELETE FROM%' LIMIT 100"
    );
  });

  test("rejects comments, multiple statements, and all write/DDL/pragma/attach keywords", () => {
    const blocked = [
      "DELETE FROM blocks WHERE id = '1'",
      "UPDATE blocks SET content = 'x'",
      "INSERT INTO blocks (id) VALUES ('1')",
      "DROP TABLE blocks",
      "ALTER TABLE blocks ADD COLUMN x TEXT",
      "PRAGMA table_info(blocks)",
      "ATTACH DATABASE '/tmp/x.db' AS x",
      "VACUUM",
      "SELECT * FROM blocks; DELETE FROM blocks",
      "SELECT * FROM blocks; SELECT 1",
      "SELECT /* bypass */ * FROM blocks",
      "SELECT * FROM blocks -- trailing comment",
      "WITH x AS (DELETE FROM blocks RETURNING *) SELECT * FROM x",
      "",
      "   ",
    ];

    for (const stmt of blocked) {
      expect(() => guardReadOnlySql(stmt)).toThrow(SiYuanError);
    }
  });
});
