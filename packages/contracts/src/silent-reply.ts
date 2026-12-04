/** Exact sentinel token a model outputs to end a turn silently without sending a visible message. */
export const SILENT_REPLY_SENTINEL = "NO_REPLY";

const MAX_SILENT_NOTE_CHARS = 120;

const SILENT_SENTINEL_RE =
  /^(?:NO_REPLY|\(\s*(?:NO_REPLY|pass)\s*\)|（\s*(?:NO_REPLY|pass)\s*）|\[\s*NO_REPLY\s*\]|【\s*NO_REPLY\s*】|`\s*NO_REPLY\s*`|\*{1,2}\s*NO_REPLY\s*\*{1,2})[.。!！]?$/i;

const SILENT_SENTINEL_PREFIXES = [
  "NO_REPLY",
  "[NO_REPLY]",
  "【NO_REPLY】",
  "`NO_REPLY`",
  "*NO_REPLY*",
  "**NO_REPLY**",
] as const;

/**
 * Matches internal stage-direction phrases models commonly emit inside a standalone parenthetical
 * or bracketed note when trying to stay silent (e.g. `(no change.)`, `（这条刚报过，不重复。）`).
 */
const SILENT_NOTE_INTENT_RE = new RegExp(
  [
    // English no-change / no-reply / silent / duplicate / skip cues
    String.raw`\bno\s+(?:change|changes|update|updates|reply|replies|response|action|need|output|message|further\s+(?:action|reply|response|update|message)|new\s+(?:change|changes|update|updates|info|information|result|results|message|messages|data|item|items|finding|findings|activity))\b`,
    String.raw`\bnothing\s+(?:new|changed|else|further|to\s+(?:report|say|add|do|share|send|update|reply|notify))\b`,
    String.raw`\b(?:stay|staying|remain|remaining|end|ending|finish|finishing|keep|keeping)\s+(?:silent|quiet)\b`,
    String.raw`\b(?:silent(?:ly)?|silence)\b`,
    String.raw`^(?:pass|skip|skipped|skipping|ignore|ignored|ignoring|muted|suppressed|omitted|still\s+waiting)[.!。！]?$`,
    String.raw`\b(?:already|just)\s+(?:reported|sent|replied|answered|handled|acknowledged|delivered|covered|notified|told|shared|posted|updated|mentioned|informed)\b`,
    String.raw`\b(?:duplicate|duplicated|redundant|stale|outdated|obsolete|superseded|irrelevant|unawaited)\b`,
    String.raw`\b(?:fyi|status)\s+only\b`,
    String.raw`\b(?:no\s+need|not\s+needed|don['’]t|do\s+not|won['’]t|will\s+not)\s+(?:to\s+)?(?:reply|respond|repeat|resend|send|message|report|acknowledge|notify|post|ping|bother|disturb)\b`,
    String.raw`\b(?:still\s+waiting|waiting\s+quietly|keep(?:ing)?\s+watching|watch(?:ing)?\s+quietly)\b`,
    // Chinese no-change / no-reply / duplicate / silent / skip cues
    String.raw`无(?:需|须|用)(?:再|重复|额外)?(?:回复|回应|重复|汇报|报告|通知|发送|发消息|打扰|操作|处理|说明|提醒|补充|多说|告知)`,
    String.raw`不(?:用|需要|必|再|要|予|做|作)(?:再|重复|额外)?(?:回复|回应|重复|汇报|报告|通知|发送|发消息|打扰|说话|发言|说明|提醒|补充|多说|告知|处理)`,
    String.raw`(?:无|没有|暂无|未见|未发现|并无|尚无)(?:任何)?(?:新)?(?:变化|变更|更新|进展|动态|新消息|新内容|异常|待办|事项|新增|需要(?:汇报|通知|回复|处理))`,
    String.raw`(?:刚|刚刚|刚才|已|已经|此前|之前|前面|上一条|刚刚才)(?:经)?(?:报过|汇报过|报告过|回复过|发过|说过|通知过|处理过|确认过|同步过|告知过|提过|交代过|答复过|发给用户|通知用户)`,
    String.raw`静默(?:结束|完成|跳过|忽略|处理|观察|等待|保持)?|保持沉默|沉默(?:结束|跳过)?`,
    String.raw`(?:^|[，,、；;：:\s])(?:直接|先|暂)?(?:跳过|忽略|略过|不发|不报|不回|免回|免报)(?:$|[，,。！!；;\s])`,
    String.raw`(?:重复|冗余|过期|过时)(?:的)?(?:消息|结果|唤醒|通知|回报|汇报|内容|事件|回执)`,
    String.raw`(?:继续|静静)(?:等待|观察|值守|监控)`,
    String.raw`(?:仅|只)(?:做|作)?内部(?:记录|备注|处理|更新)`,
    String.raw`不重复(?:汇报|报告|发送|回复|提醒|通知|发|报|说)?`,
  ].join("|"),
  "i"
);

const isOpenParen = (ch: string): boolean => ch === "(" || ch === "（";
const isCloseParen = (ch: string): boolean => ch === ")" || ch === "）";

/**
 * Returns the index of the closing delimiter that balances the opening delimiter at index 0,
 * or -1 if it is still open.
 */
const balancedWrapperEnd = (
  text: string,
  isOpen: (ch: string) => boolean,
  isClose: (ch: string) => boolean
): number => {
  if (!text || !isOpen(text[0]!)) return -1;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (isOpen(ch)) depth += 1;
    else if (isClose(ch)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
};

const extractStandaloneWrapperInner = (trimmed: string): string | null => {
  if (!trimmed || trimmed.length > MAX_SILENT_NOTE_CHARS + 4 || /[\r\n]/.test(trimmed)) return null;
  let closeIndex = -1;
  if (isOpenParen(trimmed[0]!)) {
    closeIndex = balancedWrapperEnd(trimmed, isOpenParen, isCloseParen);
  } else if (trimmed[0] === "[" || trimmed[0] === "【") {
    closeIndex = balancedWrapperEnd(
      trimmed,
      (ch) => ch === "[" || ch === "【",
      (ch) => ch === "]" || ch === "】"
    );
  }
  if (closeIndex <= 0) return null;
  const trailing = trimmed.slice(closeIndex + 1).trim();
  if (trailing !== "" && trailing !== "." && trailing !== "。") return null;
  const inner = trimmed.slice(1, closeIndex).trim();
  return inner && inner.length <= MAX_SILENT_NOTE_CHARS ? inner : null;
};

/** Whether the text is an exact silent protocol sentinel such as `NO_REPLY` or `(pass)`. */
export const isSilentSentinel = (text: string): boolean => SILENT_SENTINEL_RE.test(text.trim());

/**
 * Whether the text is a short standalone parenthetical/bracketed self-talk note
 * expressing silent/no-op/duplicate intent (e.g. `(no change.)`, `（这条刚报过，不重复。）`).
 */
export const isParentheticalSilentNote = (text: string): boolean => {
  const inner = extractStandaloneWrapperInner(text.trim());
  if (!inner) return false;
  return SILENT_NOTE_INTENT_RE.test(inner);
};

/** Whether an assistant text message represents a silent no-op that must not be delivered to chat. */
export const isSilentReplyText = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return isSilentSentinel(trimmed) || isParentheticalSilentNote(trimmed);
};

/**
 * Whether streamed partial text could still complete into a silent sentinel or standalone
 * parenthetical self-talk note, so live preview and speech should hold back briefly.
 */
export const mayBeSilentReplyPrefix = (text: string): boolean => {
  const trimmed = text.trimStart();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  for (const candidate of SILENT_SENTINEL_PREFIXES) {
    if (
      candidate.startsWith(upper) ||
      upper === `${candidate}.` ||
      upper === `${candidate}。` ||
      upper === `${candidate}!` ||
      upper === `${candidate}！`
    ) {
      return true;
    }
  }
  if (isOpenParen(trimmed[0]!)) {
    if (trimmed.length > MAX_SILENT_NOTE_CHARS + 4 || /[\r\n]/.test(trimmed)) return false;
    const closeIndex = balancedWrapperEnd(trimmed, isOpenParen, isCloseParen);
    if (closeIndex === -1) return true;
    const trailing = trimmed.slice(closeIndex + 1).trim();
    return trailing === "" || trailing === "." || trailing === "。";
  }
  return false;
};
