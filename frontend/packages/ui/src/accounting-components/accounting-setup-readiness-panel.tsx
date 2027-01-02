"use client";

import { useId, useState } from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { useTranslation } from "@lumiere/i18n";

import { Button } from "../components/button";
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "../components/process-tree";
import { cn } from "../lib/utils";

import {
  evaluateAccountingSetupReadiness,
  type AccountingReadinessAction,
  type AccountingReadinessItem,
  type AccountingSetupReadinessInput,
} from "./accounting-setup-readiness";

export interface AccountingSetupReadinessPanelProps {
  setup: AccountingSetupReadinessInput;
  action?: AccountingReadinessAction;
  onResolve?: (item: AccountingReadinessItem) => void;
  className?: string;
  /** Keep global setup status brief outside setup and blocked workflow actions. */
  compact?: boolean;
}

const ACTION_COPY: Record<
  AccountingReadinessAction,
  { subject: string; readyTitle: string; blockedTitle: string }
> = {
  invoice: {
    subject: "create customer invoices",
    readyTitle: "Invoice creation is ready",
    blockedTitle: "Invoice creation needs setup",
  },
  bill: {
    subject: "create vendor bills",
    readyTitle: "Bill creation is ready",
    blockedTitle: "Bill creation needs setup",
  },
  import: {
    subject: "import historical accounting data",
    readyTitle: "Accounting import is ready",
    blockedTitle: "Accounting import needs setup",
  },
  "journal-import": {
    subject: "import draft general journal entries",
    readyTitle: "General journal import is ready",
    blockedTitle: "General journal import needs setup",
  },
};

export function AccountingSetupReadinessPanel({
  setup,
  action,
  onResolve,
  className,
  compact = false,
}: AccountingSetupReadinessPanelProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const readiness = evaluateAccountingSetupReadiness(setup, action);
  const actionCopy = action ? ACTION_COPY[action] : undefined;
  const title = readiness.isReady
    ? (actionCopy?.readyTitle ?? "Accounting setup is ready")
    : (actionCopy?.blockedTitle ?? "Accounting setup needs attention");
  const description = readiness.isReady
    ? readiness.advisoryItems.length > 0
      ? "Required setup is complete. Review the advisory item before statutory reporting."
      : "All required accounting setup is complete."
    : `Complete the required items below before you can ${actionCopy?.subject ?? "use accounting workflows"}.`;

  const resolvedTitle = t(
    `accounting.readiness.${action ?? "all"}.${readiness.isReady ? "ready" : "blocked"}.title`,
    { defaultValue: title },
  );
  const resolvedDescription = t(
    `accounting.readiness.${action ?? "all"}.${readiness.isReady ? "ready" : "blocked"}.description`,
    { defaultValue: description },
  );

  const showItems = readiness.items.length > 0 && (!compact || expanded);

  return (
    <ProcessCard
      className={cn(className)}
      testId="accounting-setup-readiness"
    >
      <ProcessGroup
        icon={readiness.isReady ? <CheckCircle2 /> : <AlertCircle />}
        tone={readiness.isReady ? "success" : "destructive"}
        title={resolvedTitle}
        summary={resolvedDescription}
        status={readiness.isReady ? "done" : "blocked"}
        statusLabel={
          readiness.isReady
            ? "Ready"
            : `${readiness.blockingItems.length} required`
        }
        collapsible={false}
        actions={
          compact && readiness.items.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              data-testid="accounting-setup-toggle"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded
                ? t("accounting.readiness.hideDetails", {
                    defaultValue: "Hide setup details",
                  })
                : t("accounting.readiness.reviewDetails", {
                    defaultValue: "Review setup ({{count}} required)",
                    count: readiness.blockingItems.length,
                  })}
            </Button>
          ) : undefined
        }
      >
        {showItems ? (
          <div id={detailsId}>
            <ProcessBranch
              title="Readiness checks"
              summary={`${readiness.blockingItems.length} required · ${readiness.advisoryItems.length} advisory`}
            >
              {readiness.items.map((item) => {
                const isBlocking = item.severity === "blocking";
                const itemLabel = t(`accounting.readiness.items.${item.id}.label`, {
                  defaultValue: item.label,
                });
                const itemReason = t(`accounting.readiness.items.${item.id}.reason`, {
                  defaultValue: item.reason,
                });
                const itemAction = t(`accounting.readiness.items.${item.id}.action`, {
                  defaultValue: item.actionLabel,
                });
                const severityLabel = t(
                  `accounting.readiness.severity.${item.severity}`,
                  {
                    defaultValue: isBlocking ? "Required" : "Review",
                  },
                );

                return (
                  <ProcessStep
                    key={item.id}
                    testId={`accounting-readiness-${item.id}`}
                    icon={isBlocking ? <AlertCircle /> : <Info />}
                    iconTone={isBlocking ? "destructive" : "warning"}
                    title={itemLabel}
                    detail={itemReason}
                    status={isBlocking ? "blocked" : "attention"}
                    statusLabel={severityLabel}
                    actions={
                      onResolve ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onResolve(item)}
                        >
                          {itemAction}
                        </Button>
                      ) : (
                        <span className="text-xs font-medium text-foreground">
                          {itemAction}
                        </span>
                      )
                    }
                  />
                );
              })}
            </ProcessBranch>
          </div>
        ) : null}
      </ProcessGroup>
    </ProcessCard>
  );
}
