import antigravityIcon from "../../../../assets/agent-icons/antigravity.svg?url";
import codebuddyIcon from "../../../../assets/agent-icons/codebuddy.svg?url";
import commandCodeIcon from "../../../../assets/agent-icons/command-code.svg?url";
import cursorCliIcon from "../../../../assets/agent-icons/cursor-cli.svg?url";
import doubaoIcon from "../../../../assets/agent-icons/doubao.png?url";
import dshIcon from "../../../../assets/agent-icons/dsh.svg?url";
import kiroCliIcon from "../../../../assets/agent-icons/kiro-cli.svg?url";
import piIcon from "../../../../assets/agent-icons/pi.svg?url";
import qoderIcon from "../../../../assets/agent-icons/qoder.png?url";
import workbuddyIcon from "../../../../assets/agent-icons/workbuddy.svg?url";
import zcodeIcon from "../../../../assets/agent-icons/zcode.svg?url";
import claudeColorIcon from "../../../../assets/provider-icons/claude-color.svg?url";
import geminiColorIcon from "../../../../assets/provider-icons/gemini-color.svg?url";
import kimiIcon from "../../../../assets/provider-icons/kimi.svg?url";
import minimaxColorIcon from "../../../../assets/provider-icons/minimax-color.svg?url";
import openaiIcon from "../../../../assets/provider-icons/openai.svg?url";
import opencodeIcon from "../../../../assets/provider-icons/opencode.svg?url";
import xaiIcon from "../../../../assets/provider-icons/xai.svg?url";

export interface AgentIconAsset {
  url: string;
  /** Monochrome SVGs paint via CSS mask with currentColor so they adapt to light and dark themes. */
  monochrome?: boolean;
  circular?: boolean;
}

export const AGENT_ICON_ASSETS: Readonly<Record<string, AgentIconAsset>> = {
  dsh: { url: dshIcon },
  "claude-code": { url: claudeColorIcon },
  codex: { url: openaiIcon, monochrome: true },
  gemini: { url: geminiColorIcon, circular: true },
  antigravity: { url: antigravityIcon },
  opencode: { url: opencodeIcon, monochrome: true },
  pi: { url: piIcon },
  grok: { url: xaiIcon, monochrome: true },
  doubao: { url: doubaoIcon },
  mcode: { url: minimaxColorIcon },
  zcode: { url: zcodeIcon },
  qoder: { url: qoderIcon },
  codebuddy: { url: codebuddyIcon },
  workbuddy: { url: workbuddyIcon },
  "command-code": { url: commandCodeIcon },
  "cursor-cli": { url: cursorCliIcon },
  "kiro-cli": { url: kiroCliIcon },
  kimi: { url: kimiIcon, monochrome: true },
};
