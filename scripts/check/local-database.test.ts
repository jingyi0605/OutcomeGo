import { describe, expect, test } from "bun:test";
import { guardTestDatabases, isLocalPostgresUrl } from "./local-database";

const local = "postgresql://user:secret@127.0.0.1:5432/test";
const remote = "postgresql://user:secret@10.0.0.5:5432/shared";

describe("test database guard", () => {
  test("accepts only PostgreSQL on this machine", () => {
    for (const value of [local, "postgres://localhost/test", "postgresql://[::1]:55437/test"])
      expect(isLocalPostgresUrl(value)).toBe(true);
    for (const value of [remote, "postgresql://database.example/test", `${local}?host=10.0.0.5`, "file:///tmp/test", "nonsense"])
      expect(isLocalPostgresUrl(value)).toBe(false);
  });

  test("stops the run for a remote test database under any variable, without printing credentials", () => {
    for (const name of ["OUTCOMEGO_TEST_DATABASE_URL", "OPENTEAM_TEST_DATABASE_URL", "OPENTEAM_LEASE_FAULT_TEST_DATABASE_URL"]) {
      let message = "";
      try { guardTestDatabases({ [name]: remote }); } catch (error) { message = (error as Error).message; }
      expect(message).toContain(`${name} must name a PostgreSQL server on this machine`);
      expect(message).not.toContain("secret");
    }
  });

  test("removes a remote DATABASE_URL and keeps local settings", () => {
    const fromDotEnv: Record<string, string | undefined> = { DATABASE_URL: remote, OUTCOMEGO_TEST_DATABASE_URL: local };
    guardTestDatabases(fromDotEnv);
    expect(fromDotEnv).toEqual({ OUTCOMEGO_TEST_DATABASE_URL: local });
    const allLocal = { DATABASE_URL: local, OUTCOMEGO_TEST_DATABASE_URL: "" };
    guardTestDatabases(allLocal);
    expect(allLocal).toEqual({ DATABASE_URL: local, OUTCOMEGO_TEST_DATABASE_URL: "" });
  });
});
