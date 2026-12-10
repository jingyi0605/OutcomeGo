import type { ReactNode } from "react";
import type { SettingsAnchor } from "../../../lib/app-deep-links";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";

export function SettingsHeading({
  children,
  anchor,
  className,
}: {
  children: ReactNode;
  anchor?: SettingsAnchor;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <h2
      className={cn("mb-7 px-2 text-[17px] font-medium leading-6 tracking-[-0.018em]", className)}
      data-settings-anchor={anchor}
    >
      {typeof children === "string" ? t(children) : children}
    </h2>
  );
}
