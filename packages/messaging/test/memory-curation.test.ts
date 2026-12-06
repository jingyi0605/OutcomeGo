import { expect, test } from "bun:test";
import {
  memoryCurationRetireLimit,
  nextDailyCurationRun,
  parseDailyCurationTime,
  parseLegacyCurationTime,
} from "../src/memory-curation";

test("curation retires 20 percent rounded up within the 3–30 range", () => {
  expect([0, 15, 16, 149, 151, 1_000].map(memoryCurationRetireLimit)).toEqual([3, 3, 4, 30, 30, 30]);
});

test("daily curation time parser validates HH:MM and computes zone-aware next run", () => {
  expect(parseDailyCurationTime("03:00")).toEqual({ hour: 3, minute: 0 });
  expect(parseDailyCurationTime("23:59")).toEqual({ hour: 23, minute: 59 });
  expect(() => parseDailyCurationTime("24:00")).toThrow("HH:MM");
  expect(() => parseDailyCurationTime("3:00")).toThrow("HH:MM");

  const after = new Date("2026-12-06T00:00:00Z");
  const singapore = nextDailyCurationRun("03:00", "Asia/Singapore", after);
  expect(singapore.toISOString()).toBe("2026-12-06T19:00:00.000Z");

  expect(parseLegacyCurationTime("0 3 * * *")).toBe("03:00");
  expect(parseLegacyCurationTime("30 22 * * *")).toBe("22:30");
  expect(parseLegacyCurationTime("CRON_TZ=Asia/Shanghai 15 4 * * *")).toBe("04:15");
  expect(parseLegacyCurationTime("0 */6 * * *")).toBe("03:00");
  expect(parseLegacyCurationTime(null)).toBe("03:00");
});
