import { expect, test } from "bun:test";
import { memoryCurationRetireLimit } from "../src/memory-curation";

test("curation retires 20 percent rounded up within the 3–30 range", () => {
  expect([0, 15, 16, 149, 151, 1_000].map(memoryCurationRetireLimit)).toEqual([3, 3, 4, 30, 30, 30]);
});
