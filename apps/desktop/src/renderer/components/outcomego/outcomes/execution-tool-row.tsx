import { CircleAlert, FileText, Globe, LoaderCircle, Terminal, Wrench } from "lucide-react";
import { useI18n } from "../../../lib/i18n";

type ToolInfo = {
  name: string;
  command?: string;
  output?: string;
  exitCode?: number;
};

const jsonString = (content: string, key: string) => {
  const match = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(content);
  try {
    return match ? (JSON.parse(match[1]!) as string) : undefined;
  } catch {
    return undefined;
  }
};

function toolInfo(content: string, role: string): ToolInfo {
  const fallback = role === "file_change" ? "file_change" : "tool";
  try {
    const value = JSON.parse(content);
    return {
      name: typeof value.tool === "string" && value.tool ? value.tool : fallback,
      command: typeof value.command === "string" ? value.command : undefined,
      output: typeof value.output === "string" ? value.output : undefined,
      exitCode: typeof value.exit_code === "number" ? value.exit_code : undefined,
    };
  } catch {
    return { name: jsonString(content, "tool") ?? fallback, command: jsonString(content, "command") };
  }
}

function toolIcon(role: string, name: string) {
  if (role === "file_change") return FileText;
  if (name === "Shell" || role === "command") return Terminal;
  if (name.startsWith("browser_")) return Globe;
  return Wrench;
}

export default function ExecutionToolRow({ row, time }: {
  row: { content: string; role: string; status: string; at: string };
  time: string;
}) {
  const { t } = useI18n();
  const info = toolInfo(row.content, row.role);
  const source = info.command ?? info.output ?? "";
  const line = source.split("\n").find((text) => text.trim()) ?? "";
  const preview = line.replace(/\s+/g, " ").trim().slice(0, 200);
  const hasExitError = (info.exitCode ?? 0) !== 0;
  const Icon = toolIcon(row.role, info.name);
  const details = [info.command, info.output ?? (info.command === undefined ? t("Private tool details are omitted.") : "")]
    .filter(Boolean).join("\n\n");
  return (
    <li data-message-role={row.role}>
      <details className="outcome-execution-tool" data-failed={row.status === "failed" || hasExitError || undefined}>
        <summary title={preview || undefined}>
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <strong className="outcome-execution-tool-type">{row.role === "file_change" ? t("File change") : info.name}</strong>
          <span className="outcome-execution-tool-preview">{preview}</span>
          {hasExitError && <span className="outcome-execution-tool-state">{t("Exit {code}", { code: info.exitCode })}</span>}
          {row.status === "running" && <LoaderCircle aria-label={t(row.status)} className="size-3 animate-spin" />}
          {row.status === "failed" && <CircleAlert aria-label={t(row.status)} className="size-3" />}
          <time dateTime={row.at}>{time}</time>
        </summary>
        <pre>{details}</pre>
      </details>
    </li>
  );
}
