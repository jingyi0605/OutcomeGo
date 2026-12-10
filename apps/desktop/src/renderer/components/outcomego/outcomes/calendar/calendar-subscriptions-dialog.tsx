import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../ui/dialog";
import { useI18n } from "../../../../lib/i18n";
import { CalendarSettings } from "../../settings/calendar-settings";

type CalendarSubscriptionsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export default function CalendarSubscriptionsDialog({ open, onOpenChange }: CalendarSubscriptionsDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Calendar subscriptions")}</DialogTitle>
          <DialogDescription>
            {t("Subscribe to your schedule from Apple Calendar, Google Calendar or Outlook, and manage existing links.")}
          </DialogDescription>
        </DialogHeader>
        <CalendarSettings />
      </DialogContent>
    </Dialog>
  );
}
