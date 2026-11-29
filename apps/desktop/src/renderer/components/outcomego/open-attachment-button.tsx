import type { AssetRef } from "@outcomego/contracts";
import { ArrowUpRight, ChevronDown, FolderOpen, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../client/outcomego-api";
import { useI18n } from "../../lib/i18n";
import {
  type AssetApplication,
  type AssetApplicationCatalog,
  type AssetOpenAction,
  localAssetExtension,
  preferredAssetApplication,
} from "../../lib/open-asset";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import "./open-attachment-button.css";

const fallbackCatalog: AssetApplicationCatalog = {
  applications: [],
  defaultId: null,
  canOpenDefault: true,
  canChooseAnother: false,
};

function ApplicationIcon({ application }: { application?: AssetApplication }) {
  if (!application?.icon) return <ArrowUpRight aria-hidden="true" size={15} />;
  return <img aria-hidden="true" alt="" draggable={false} src={application.icon} width={16} height={16} />;
}

export function OpenAttachmentButton({ attachment, overlay = false }: { attachment: AssetRef; overlay?: boolean }) {
  const files = globalThis.window?.outcomego?.files;
  const extension = localAssetExtension(attachment.fileName);
  if (!extension || attachment.fileName.length > 512 || !files?.applications || !files.openWith) return null;
  return <OpenAttachmentControl key={extension} attachment={attachment} extension={extension} overlay={overlay} />;
}

function OpenAttachmentControl({ attachment, extension, overlay }: {
  attachment: AssetRef;
  extension: string;
  overlay: boolean;
}) {
  const { t } = useI18n();
  const desktop = window.outcomego!;
  const [catalog, setCatalog] = useState<AssetApplicationCatalog | null>(null);
  const [queryFailed, setQueryFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let active = true;
    void desktop.files.applications?.(`attachment.${extension}`).then((result) => {
      if (!active) return;
      setCatalog(result);
      setQueryFailed(false);
    }, () => {
      if (!active) return;
      setCatalog(fallbackCatalog);
      setQueryFailed(true);
    });
    return () => { active = false; };
  }, [desktop.files, extension, revision]);

  const preferred = catalog && preferredAssetApplication(catalog);
  const revealLabel = desktop.platform === "darwin"
    ? t("Show local copy in Finder")
    : desktop.platform === "win32"
      ? t("Show local copy in File Explorer")
      : t("Show local copy in file manager");
  const primaryAction: AssetOpenAction = preferred && preferred.id !== catalog?.defaultId
    ? { kind: "application", id: preferred.id }
    : catalog?.canOpenDefault ? { kind: "default" } : { kind: "reveal" };
  const defaultLabel = t("Open with the default application");
  const primaryLabel = preferred
    ? t("Open in {app}", { app: preferred.name })
    : primaryAction.kind === "reveal" && catalog ? revealLabel : defaultLabel;

  function launch(action: AssetOpenAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void desktop.files.openWith?.({ fileName: attachment.fileName, url: api.assetUrl(attachment, true) }, action)
      .catch(() => {
        toast.error(t("Couldn’t open file in a local application"));
        setRevision((previous) => previous + 1);
      })
      .finally(() => {
        inFlight.current = false;
        setBusy(false);
      });
  }

  return (
    <DropdownMenu modal={false} onOpenChange={(open) => {
      if (open && catalog && !queryFailed) setRevision((previous) => previous + 1);
    }}>
      <div className="attachment-open-split" data-overlay={overlay || undefined} aria-busy={busy || !catalog}>
        <button aria-label={primaryLabel} disabled={busy || !catalog} onClick={() => launch(primaryAction)} title={primaryLabel} type="button">
          {busy ? <LoaderCircle aria-hidden="true" className="attachment-open-spinner" size={15} />
            : catalog && primaryAction.kind === "reveal" ? <FolderOpen aria-hidden="true" size={15} />
            : <ApplicationIcon application={preferred ?? undefined} />}
        </button>
        <DropdownMenuTrigger asChild>
          <button aria-label={t("Open with local application")} disabled={busy} title={t("Open with local application")} type="button">
            <ChevronDown aria-hidden="true" size={12} />
          </button>
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent align="end" className="attachment-open-menu" collisionPadding={12} sideOffset={7}>
        <div className="attachment-open-apps">
          {!catalog && <DropdownMenuItem disabled>{t("Finding local applications…")}</DropdownMenuItem>}
          {catalog?.applications.map((application) => (
            <DropdownMenuItem key={application.id} onSelect={() => launch(application.id === "default"
              ? { kind: "default" } : { kind: "application", id: application.id })}>
              <ApplicationIcon application={application} />
              <span className="attachment-open-name">{application.name}</span>
              {application.id === catalog.defaultId && <span className="attachment-open-default">{t("Default")}</span>}
            </DropdownMenuItem>
          ))}
          {catalog?.canOpenDefault && !catalog.defaultId && (
            <DropdownMenuItem onSelect={() => launch({ kind: "default" })}>
              <ApplicationIcon /> {defaultLabel}
            </DropdownMenuItem>
          )}
          {catalog && !catalog.canOpenDefault && catalog.applications.length === 0 && (
            <DropdownMenuItem disabled>{t("No compatible local applications")}</DropdownMenuItem>
          )}
          {queryFailed && (
            <DropdownMenuItem onSelect={() => { setCatalog(null); setQueryFailed(false); setRevision((previous) => previous + 1); }}>
              {t("Retry application lookup")}
            </DropdownMenuItem>
          )}
        </div>
        <DropdownMenuSeparator className="attachment-open-separator" />
        {catalog?.canChooseAnother && (
          <DropdownMenuItem onSelect={() => launch({ kind: "choose" })}>
            <ApplicationIcon /> {t("Choose another application…")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => launch({ kind: "reveal" })}>
          <FolderOpen aria-hidden="true" size={16} /> {revealLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
