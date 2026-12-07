import type { OutcomeStatus } from "@outcomego/contracts/outcomes";

export const outcomeStatusLabels: Record<OutcomeStatus, string> = {
  draft: "Draft",
  planning: "Planning",
  pending_approval: "Awaiting approval",
  approved: "Starting execution",
  running: "Running",
  review_pending: "Awaiting review",
  accepted: "Accepted",
  decision_pending: "Awaiting decision",
  human_action_pending: "Awaiting human action",
  paused: "Paused",
  failed: "Failed",
  cancelled: "Cancelled",
  scheduled: "Scheduled",
  preparing: "Preparing",
  suggested: "Suggested",
  open: "Open",
  waiting: "Waiting",
  exploring: "Exploring",
  active: "Active",
  archived: "Archived",
};
