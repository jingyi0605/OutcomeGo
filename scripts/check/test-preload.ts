// Loaded by `bun test` before any test file, through the bunfig.toml of each directory that runs
// database tests.
import { guardTestDatabases } from "./local-database";

try {
  guardTestDatabases(process.env);
} catch (error) {
  console.error((error as Error).message);
  // Exit outright: a thrown error is only reported against one file at a time.
  process.exit(1);
}
