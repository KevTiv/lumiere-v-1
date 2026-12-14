"use client"

import { ticketIsClosable, ticketIsReopenable } from "@/lib/helpdesk-display"
import { useTranslation } from "@lumiere/i18n"
import {
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  ModularForm,
} from "@lumiere/ui"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import type { FormConfig } from "@lumiere/ui"
import { LifeBuoy } from "lucide-react"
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
  const canClose = ticketIsClosable({ state: stateTag })
  const canReopen = ticketIsReopenable({ state: stateTag })

  const HeaderIcon = LifeBuoy

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ErpModalContent size="record" className="bg-card">
        <ErpModalHeader>
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 flex-shrink-0">
              <HeaderIcon className="h-4 w-4 text-primary" />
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
        </ErpModalHeader>

        <ErpModalBody>
          <ModularForm
            key={formConfig.id}
            config={{
              ...formConfig,
              title: "",
              description: "",
            }}
            onSubmit={onSave}
            onCancel={() => onOpenChange(false)}
          />
          {discussion ? (
            <section className="border-t border-border/50 pt-4" data-testid="helpdesk-ticket-discussion">
              <h3 className="mb-3 text-sm font-medium">{t("helpdesk.discussion", { defaultValue: "Discussion" })}</h3>
              {discussion}
            </section>
          ) : null}
        </ErpModalBody>

        {(canClose || canReopen) && (
          <ErpModalFooter className="sm:justify-start">
            {canClose && (
              <Button
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={() => {
                  phCapture('helpdesk_ticket_closed')
                  void onCloseTicket()
                }}
              >
                {t("helpdesk.forms.ticketDetail.closeTicket")}
              </Button>
            )}
            {canReopen && (
              <Button
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={() => void onReopenTicket()}
              >
                {t("helpdesk.forms.ticketDetail.reopenTicket")}
              </Button>
            )}
          </ErpModalFooter>
        )}
      </ErpModalContent>
    </Dialog>
  )
}
