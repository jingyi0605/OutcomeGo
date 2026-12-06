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
 * Matches internal stage-direction phrases models commonly emit inside a parenthetical
 * or bracketed note when trying to stay silent (e.g. `(no change.)`, `（这条刚报过，不重复。）`,
 * `（没有需要你处理的事项，这条就不打扰你了。）`).
 */
const SILENT_NOTE_INTENT_RE = new RegExp(
  [
    // English no-change / no-reply / silent / duplicate / skip / no-disturb cues
    String.raw`\bno\s+(?:change|changes|update|updates|reply|replies|response|action|need|output|message|user\s+action|further\s+(?:action|reply|response|update|message)|new\s+(?:change|changes|update|updates|info|information|result|results|message|messages|data|item|items|finding|findings|activity))\b`,
    String.raw`\bnothing\s+(?:new|changed|else|further|to\s+(?:report|say|add|do|share|send|update|reply|notify)|requires?\s+(?:your\s+)?(?:action|attention))\b`,
    String.raw`\b(?:stay|staying|remain|remaining|end|ending|finish|finishing|keep|keeping)\s+(?:silent|quiet)\b`,
    String.raw`\bsilent\s+(?:turn|wake|skip|no-?op|completion|contribution|pass)\b`,
    String.raw`^(?:silent(?:ly)?|silence|quiet(?:ly)?|pass|skip|skipped|skipping|ignore|ignored|ignoring|muted|suppressed|omitted|still\s+waiting)[.!。！]?$`,
    String.raw`\b(?:already|just)\s+(?:reported|sent|replied|answered|handled|acknowledged|delivered|covered|notified|told|shared|posted|updated|mentioned|informed)\b`,
    String.raw`\b(?:duplicate|duplicated|redundant|stale|outdated|obsolete|superseded|irrelevant|unawaited)\b`,
    String.raw`\b(?:fyi|status)\s+only\b`,
    String.raw`\b(?:no\s+need|not\s+needed|don['’]t|do\s+not|won['’]t|will\s+not)\s+(?:to\s+)?(?:reply|respond|repeat|resend|send|message|report|acknowledge|notify|post|ping|bother|disturb)\b`,
    String.raw`\bnot\s+worth\s+(?:disturbing|bothering|sending|reporting|notifying)\b`,
    String.raw`\b(?:still\s+waiting|waiting\s+quietly|keep(?:ing)?\s+watching|watch(?:ing)?\s+quietly)\b`,
    // Chinese no-change / no-reply / duplicate / silent / skip / no-disturb cues
    String.raw`无(?:需|须|用)(?:你|用户|我|人工|再|重复|额外)?(?:回复|回应|重复|汇报|报告|通知|发送|发消息|打扰|打搅|操作|处理|说明|提醒|补充|多说|告知|动手|介入|干预|关注)`,
    String.raw`不(?:用|需要|必|再|要|予|做|作)(?:你|用户|我|再|重复|额外)?(?:回复|回应|重复|汇报|报告|通知|发送|发消息|打扰|打搅|吵|说话|发言|说明|提醒|补充|多说|告知|处理|动手|介入|干预|跟进)`,
    String.raw`不(?:再|用|必|要|会|去|另行|单独|半夜|夜间|多|重复)?(?:打扰|打搅|吵(?:你|到|醒)?|惊动|刷屏)`,
    String.raw`(?:无|没有|暂无|未见|未发现|并无|尚无)(?:任何)?(?:新)?(?:变化|变更|更新|进展|动态|新消息|新内容|异常|待办|事项|新增|需要(?:你|用户|我|人工|进一步|额外)?(?:汇报|通知|回复|处理|操作|关注|干预|动手|介入|跟进|行动))`,
    String.raw`(?:刚|刚刚|刚才|已|已经|此前|之前|前面|上一条|刚刚才)(?:经)?(?:报过|汇报过|报告过|回复过|发过|说过|通知过|处理过|确认过|同步过|告知过|提过|交代过|答复过|发给用户|通知用户)`,
    String.raw`^(?:静默|保持沉默|沉默)[。！!.]?$`,
    String.raw`静默(?:结束|完成|跳过|忽略|处理|观察|等待|保持|即可)|保持沉默|沉默(?:结束|跳过|处理)`,
    String.raw`(?:^|[，,、；;：:\s])(?:直接|先|暂)?(?:跳过|忽略|略过|不发|不报|不回|免回|免报)(?:$|[，,。！!；;\s])`,
    String.raw`(?:^|[，,、；;：:\s就也先暂这该条])不(?:再|用|必|要|会|予|另行|单独)?(?:发|报|回|通知|汇报|同步|提醒|推送|转发)(?:给?(?:用户|你))?了?(?:$|[，,。！!；;\s])`,
    String.raw`(?:重复|冗余|过期|过时)(?:的)?(?:消息|结果|唤醒|通知|回报|汇报|内容|事件|回执)`,
    String.raw`(?:继续|静静)(?:等待|观察|值守|监控)`,
    String.raw`^(?:先|暂)?(?:等|等待)(?:小结|汇总|结果|消息|通知|回复|完成|跑完|更新|进一步|下一步)(?:吧|了)?[.。!！]?$`,
    String.raw`(?:等有|有|等)(?:新)?(?:结果|进展|变化|消息|更新)(?:后|了)?再(?:报|汇报|通知|说|同步|发|喊我|回复)`,
    String.raw`(?:值守|例程|监控|订阅)(?:已|已经)?(?:结束|停止|关闭|删除|移除)(?:并(?:删除|移除|关闭))?[.。!！]?$`,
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

const isSilentNoteInner = (inner: string): boolean =>
  isSilentSentinel(inner) || SILENT_NOTE_INTENT_RE.test(inner);

/** Whether the text is an exact silent protocol sentinel such as `NO_REPLY` or `(pass)`. */
export const isSilentSentinel = (text: string): boolean => SILENT_SENTINEL_RE.test(text.trim());

/**
 * Whether the text is a short standalone parenthetical/bracketed self-talk note
 * expressing silent/no-op/duplicate intent (e.g. `(no change.)`, `（这条刚报过，不重复。）`).
 */
export const isParentheticalSilentNote = (text: string): boolean => {
  const inner = extractStandaloneWrapperInner(text.trim());
  if (!inner) return false;
  return isSilentNoteInner(inner);
};

/**
 * Strips one or more leading parenthetical silent self-talk notes while keeping trailing
 * whitespace intact for streaming preview/speech (e.g. `（beta.8 刚报过。）要我核一下？` -> `要我核一下？`).
 * Returns `""` when the entire text is a silent sentinel or silent note.
 */
export const stripLeadingSilentNotes = (text: string): string => {
  let current = text.trimStart();
  if (!current) return "";
  if (isSilentSentinel(current) || isParentheticalSilentNote(current)) return "";

  while (current && isOpenParen(current[0]!)) {
    const closeIndex = balancedWrapperEnd(current, isOpenParen, isCloseParen);
    if (closeIndex <= 0) break;
    const inner = current.slice(1, closeIndex).trim();
    if (!inner || inner.length > MAX_SILENT_NOTE_CHARS || /[\r\n]/.test(inner)) break;
    if (!isSilentNoteInner(inner)) break;

    let rest = current.slice(closeIndex + 1);
    if (rest.startsWith(".") || rest.startsWith("。")) {
      rest = rest.slice(1);
    }
    rest = rest.replace(/^[ \t]*[-—–]+(?:[ \t]+|$)/, "");
    current = rest.trimStart();
    if (!current || isSilentSentinel(current) || isParentheticalSilentNote(current)) return "";
  }

  return current;
};

/**
 * Removes standalone silent sentinels/notes (returning `""`) and strips any leading parenthetical
 * silent self-talk prefix while preserving genuine user-facing reply text.
 */
export const sanitizeSilentReplyText = (text: string): string => stripLeadingSilentNotes(text).trim();

/** Whether an assistant text message represents a silent no-op that must not be delivered to chat. */
export const isSilentReplyText = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return sanitizeSilentReplyText(trimmed) === "";
};

/**
 * Whether streamed partial text could still complete into a silent sentinel or standalone
 * parenthetical self-talk note, so live preview and speech should hold back briefly.
 */
export const mayBeSilentReplyPrefix = (text: string): boolean => {
  const trimmed = text.trimStart();
  if (!trimmed) return true;
  const remaining = stripLeadingSilentNotes(trimmed);
  if (!remaining) return true;
  if (remaining !== trimmed && /^[.。\-—–:：;；\s]+$/.test(remaining)) return true;

  const upper = remaining.toUpperCase();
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
  if (isOpenParen(remaining[0]!)) {
    if (remaining.length > MAX_SILENT_NOTE_CHARS + 4 || /[\r\n]/.test(remaining)) return false;
    const closeIndex = balancedWrapperEnd(remaining, isOpenParen, isCloseParen);
    if (closeIndex === -1) return true;
    const trailing = remaining.slice(closeIndex + 1).trim();
    return trailing === "" || trailing === "." || trailing === "。";
  }
  return false;
};
