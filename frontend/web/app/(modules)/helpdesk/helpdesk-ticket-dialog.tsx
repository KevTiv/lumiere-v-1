"use client"

import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@lumiere/ui/components/popover"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ModularForm,
} from "@lumiere/ui"
import type { FormConfig } from "@lumiere/ui"
import { Ellipsis, LifeBuoy } from "lucide-react"
import { phCapture } from "@/lib/posthog-browser"

interface HelpdeskTicketDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  formConfig: FormConfig
  stateTag: string
  onSave: (data: Record<string, unknown>) => void | Promise<void>
  onCloseTicket: () => void | Promise<void>
  onReopenTicket: () => void | Promise<void>
  isBusy?: boolean
  /** Notes and followers for the ticket, shown under the form. */
  discussion?: React.ReactNode
}

export function HelpdeskTicketDialog({
  open,
  onOpenChange,
  formConfig,
  stateTag,
  onSave,
  onCloseTicket,
  onReopenTicket,
  isBusy,
  discussion,
}: HelpdeskTicketDialogProps) {
  const { t } = useTranslation()
  const canClose = stateTag !== "Closed" && stateTag !== "Cancelled"
  const canReopen = stateTag === "Closed" || stateTag === "Cancelled"

  const [dirty, setDirty] = useState(false)
  const ticketActions = (canClose || canReopen) && (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="outline"
            aria-label={t("helpdesk.forms.ticketDetail.actions")}
            disabled={isBusy}
          />
        }
      >
        <Ellipsis />
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-60" aria-label={t("helpdesk.forms.ticketDetail.actions")}>
        {dirty && <p className="text-sm text-muted-foreground">{t("helpdesk.forms.ticketDetail.unsaved")}</p>}
        <Button
          type="button"
          variant="secondary"
          disabled={isBusy || dirty}
          onClick={() => {
            if (canClose) {
              phCapture("helpdesk_ticket_closed")
              void onCloseTicket()
            } else {
              void onReopenTicket()
            }
          }}
        >
          {canClose ? t("helpdesk.forms.ticketDetail.closeTicket") : t("helpdesk.forms.ticketDetail.reopenTicket")}
        </Button>
      </PopoverContent>
    </Popover>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="record" layout="bounded" className="bg-card">
        <DialogHeader className="border-b border-border/50 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 flex-shrink-0">
              <LifeBuoy className="h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold leading-tight">
                {formConfig.title}
              </DialogTitle>
              {formConfig.description ? (
                <DialogDescription className="text-xs mt-0.5">
                  {formConfig.description}
                </DialogDescription>
              ) : null}
            </div>
          </div>
        </DialogHeader>

        <DialogBody className="scroll-pb-24">
          <ModularForm
            key={formConfig.id}
            config={{
              ...formConfig,
              title: "",
              description: "",
            }}
            className="[&_[data-form-actions]]:sticky [&_[data-form-actions]]:bottom-0 [&_[data-form-actions]]:z-10 [&_[data-form-actions]]:bg-card [&_[data-form-actions]]:px-0 [&_[data-form-actions]]:gap-2"
            leadingActions={ticketActions}
            onDirtyChange={setDirty}
            isPending={isBusy}
            onSubmit={onSave}
            onCancel={() => onOpenChange(false)}
          />
          {discussion ? (
            <section className="mt-6 border-t border-border/50 pt-5" data-testid="helpdesk-ticket-discussion">
              <h3 className="mb-3 text-sm font-medium">{t("helpdesk.discussion", { defaultValue: "Discussion" })}</h3>
              {discussion}
            </section>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
