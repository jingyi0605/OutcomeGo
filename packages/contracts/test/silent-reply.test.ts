import { describe, expect, test } from "bun:test";
import {
  isParentheticalSilentNote,
  isSilentReplyText,
  isSilentSentinel,
  mayBeSilentReplyPrefix,
  sanitizeSilentReplyText,
  SILENT_REPLY_SENTINEL,
  stripLeadingSilentNotes,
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
      "（没有需要你处理的事项，这条就不打扰你了。）",
      "（这条我记下了，等 beta.28 发出来一起报你，不半夜吵你。）",
      "（值守例程已结束并删除。）",
      "（等小结。）",
      "（先到这，有结果再喊我。）",
      "（暂无需要用户关注的异常，先不发了。）",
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
      "(nothing requires your action, won't disturb.)",
      "(not worth bothering the user.)",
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
      expect(sanitizeSilentReplyText(note)).toBe("");
    }
    expect(isSilentReplyText("（beta.8 刚报过。）（不重复。）")).toBe(true);
  });

  test("strips leading parenthetical silent notes while preserving genuine body text", () => {
    expect(
      sanitizeSilentReplyText(
        "（beta.8 刚报过。）要我顺手核一下 npm 上 `0.2.3-beta.8` 是否已挂、`latest` 有没有切过去吗？"
      )
    ).toBe("要我顺手核一下 npm 上 `0.2.3-beta.8` 是否已挂、`latest` 有没有切过去吗？");
    expect(
      sanitizeSilentReplyText("（这条刚报过，不重复。）\n顺便确认一下，PR #121 需要我现在合并吗？")
    ).toBe("顺便确认一下，PR #121 需要我现在合并吗？");
    expect(sanitizeSilentReplyText("(already reported.) — Want me to check npm as well?")).toBe(
      "Want me to check npm as well?"
    );
    expect(sanitizeSilentReplyText("（beta.8 刚报过。）（不重复。）真正想问的是这件事。")).toBe(
      "真正想问的是这件事。"
    );
    expect(sanitizeSilentReplyText("（无变化）\n第二行正文")).toBe("第二行正文");
    expect(stripLeadingSilentNotes("（beta.8 刚报过。）正文 ")).toBe("正文 ");

    for (const preserved of [
      "（补充）明天三点开会",
      "(Note) No change is needed for the config file.",
      "（静默模式）已开启",
      "(silent mode) is enabled",
      "【监控巡检 - 无变化】\n详细检查结果如下。",
      "[no change](https://example.com)",
      "（我的名字刚更新为 duo'duo，之后就这么叫我吧。）",
      "（另外昨天本地 main 领先 6 个提交一直没推，你要是想推我一起说了。）",
    ]) {
      expect(sanitizeSilentReplyText(preserved)).toBe(preserved);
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
      "（我的名字刚更新为 duo'duo，之后就这么叫我吧。）",
      "（另外昨天本地 main 领先 6 个提交一直没推，你要是想推我一起说了。）",
      "（静默模式）已开启",
      "(silent mode) is enabled",
      "【监控巡检 - 无变化】\n详细检查结果如下。",
      "[no change](https://example.com)",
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
      "（beta.8 刚报过。）—",
      "（beta.8 刚报过。）（不重复",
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
      "（beta.8 刚报过。）要我顺手核一下",
      "(Note) Here is the answer",
      "[Go tour](https://go.dev/tour/)",
      `(${"a".repeat(130)}`,
      "（第一行\n第二行",
    ]) {
      expect(mayBeSilentReplyPrefix(nonPrefix)).toBe(false);
    }
  });
});
