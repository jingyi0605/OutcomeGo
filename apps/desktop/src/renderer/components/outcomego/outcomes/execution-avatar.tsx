import { Suspense, lazy } from "react";
import type { BotView } from "@outcomego/contracts";

const BotAvatar = lazy(() => import("../avatar").then((module) => ({ default: module.BotAvatar })));

export type OutcomeExecutionBot = { id: string; name: string } & Partial<
  Pick<BotView, "color" | "icon" | "hasAvatar" | "updatedAt" | "status">
>;

export function ExecutionAvatar({ bot }: { bot?: OutcomeExecutionBot }) {
  const avatarBot = bot?.color !== undefined && bot.icon !== undefined
    ? { ...bot, color: bot.color, icon: bot.icon }
    : undefined;
  return (
    <Suspense fallback={<span aria-hidden="true" className="size-[22px] shrink-0" />}>
      <BotAvatar bot={avatarBot} size="sm" />
    </Suspense>
  );
}
