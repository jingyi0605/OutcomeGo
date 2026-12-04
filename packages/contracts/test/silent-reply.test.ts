import { describe, expect, test } from "bun:test";
import {
  isParentheticalSilentNote,
  isSilentReplyText,
  isSilentSentinel,
  mayBeSilentReplyPrefix,
  SILENT_REPLY_SENTINEL,
} from "../src/silent-reply";

describe("silent reply detection", () => {
  test("recognizes exact silent sentinels", () => {
    for (const sentinel of [
      SILENT_REPLY_SENTINEL,
      "no_reply",
      "  NO_REPLY. ",
      "(NO_REPLY)",
      "（NO_REPLY）",
      "[NO_REPLY]",
      "【NO_REPLY】",
      "`NO_REPLY`",
      "**NO_REPLY**",
      "(pass)",
      "（pass）",
      "( pass ).",
    ]) {
      expect(isSilentSentinel(sentinel)).toBe(true);
      expect(isSilentReplyText(sentinel)).toBe(true);
    }

    for (const nonSentinel of [
      "Pass",
      "No reply.",
      "NO_REPLY means stay silent.",
      "(pass) I agree",
      "",
      "   ",
    ]) {
      expect(isSilentSentinel(nonSentinel)).toBe(false);
    }
  });

  test("recognizes Chinese and English parenthetical/bracketed self-talk notes", () => {
    for (const note of [
      "（这条刚报过，不重复。）",
      "（已报过，不重复）",
      "（刚汇报过，不再重复）",
      "（无变化）",
      "（暂无新变化，继续观察）",
      "（无需回复）",
      "（不用回复，已记录）",
      "（重复唤醒，忽略）",
      "（已发给用户，静默结束）",
      "（仅作内部记录）",
      "（跳过）",
      "【无需回复】",
      "(no change.)",
      "(no change)",
      "(nothing new to report.)",
      "(already reported, skipping.)",
      "(already handled; staying silent)",
      "(duplicate wake, no reply needed)",
      "(stay silent)",
      "(silent)",
      "(fyi only, no action needed)",
      "(still waiting)",
      "[no change]",
      "（这条 #8 的结果刚报过（见上文），不重复。）",
    ]) {
      expect(isParentheticalSilentNote(note)).toBe(true);
      expect(isSilentReplyText(note)).toBe(true);
    }
  });

  test("does not suppress genuine user-facing replies", () => {
    for (const reply of [
      "(hello)",
      "(1, 2)",
      "(+ 1 2)",
      "（顺便提一句，明天上午 10 点开会）",
      "（补充：附件已经保存到桌面了）",
      "（好的，收到）",
      "(Yes, that works)",
      "No change was found in the repository after running git status.",
      "这条刚报过，不重复。",
      "(Note) No change is needed for the config file.",
      "(a) (no change)",
      "[Go tour](https://go.dev/tour/)",
      "No",
      "No.",
      "Pass",
      "Done.",
      "（无变化）\n第二行正文",
    ]) {
      expect(isSilentReplyText(reply)).toBe(false);
    }
  });

  test("buffers only sentinel and short parenthetical prefixes during streaming", () => {
    for (const prefix of [
      "",
      "   ",
      "N",
      "No",
      "NO_",
      "NO_REPLY",
      "[NO_R",
      "(",
      "（",
      "（这条刚报过",
      "（这条刚报过，不重复。）",
      "(no change.)",
    ]) {
      expect(mayBeSilentReplyPrefix(prefix)).toBe(true);
    }

    for (const nonPrefix of [
      "好的，我马上查",
      "The first part",
      "No,",
      "No.",
      "Node.js",
      "（补充）明天三点开会",
      "(Note) Here is the answer",
      "[Go tour](https://go.dev/tour/)",
      `(${"a".repeat(130)}`,
      "（第一行\n第二行",
    ]) {
      expect(mayBeSilentReplyPrefix(nonPrefix)).toBe(false);
    }
  });
});
