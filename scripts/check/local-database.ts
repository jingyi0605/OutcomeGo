const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a connection string names a PostgreSQL server on this machine. */
export function isLocalPostgresUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  // pg lets a `host` query parameter override the host in the address.
  return ["postgres:", "postgresql:"].includes(url.protocol) &&
    LOCAL_HOSTS.has(url.hostname) && !url.searchParams.has("host");
}

/**
 * Keeps a test process away from shared databases: tests delete rows and truncate whole tables.
 * A remote test database stops the run. A remote DATABASE_URL, which Bun loads from `.env` on its
 * own, is removed so that nothing can fall back to it.
 */
export function guardTestDatabases(environment: Record<string, string | undefined>): void {
  const remote = Object.entries(environment)
    .filter(([name, value]) => name.endsWith("_TEST_DATABASE_URL") && value && !isLocalPostgresUrl(value))
    .map(([name]) => name);
  if (remote.length) {
    // Only the variable names are reported: the values carry credentials.
    throw new Error(
      `Refusing to run tests: ${remote.join(", ")} must name a PostgreSQL server on this machine. ` +
      "Database tests delete data; run them with `bash scripts/test-db.sh`.",
    );
  }
  if (environment.DATABASE_URL && !isLocalPostgresUrl(environment.DATABASE_URL)) delete environment.DATABASE_URL;
}
