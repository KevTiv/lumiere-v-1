"use client"

import { rowNumber } from "@/lib/row-number"
import { useMemo, useState } from "react"

import { useTranslation } from "@lumiere/i18n"
import { CheckSquare, ClipboardList } from "lucide-react"
import { Button } from "@lumiere/ui/components/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "@lumiere/ui/components/process-tree"
import type { QueryRows } from "@lumiere/query-hooks/http"
import {
  useAssignOnboardingTemplate,
  useCompleteOnboardingItem,
  useMarkOnboardingDone,
  useOnboardingProgress,
  useOnboardingTemplateItems,
  useOnboardingTemplates,
} from "@lumiere/query-hooks/hooks/hr"

function rowId(row: Record<string, unknown>): number {
  return Number(row.id ?? row.Id ?? 0)
}

interface HrOnboardingPanelProps {
  organizationId: bigint
  companyId: bigint
  employeeId: number
}

/** Employee record sheet tab — hire onboarding checklist progress. */
export function HrOnboardingPanel({ organizationId, companyId, employeeId }: HrOnboardingPanelProps) {
  const { t } = useTranslation()
  const { data: templates = [] } = useOnboardingTemplates(organizationId)
  const { data: templateItems = [] } = useOnboardingTemplateItems(organizationId)
  const { data: progress = [] } = useOnboardingProgress(organizationId)
  const assignTemplate = useAssignOnboardingTemplate(organizationId, companyId)
  const completeItem = useCompleteOnboardingItem(organizationId, companyId)
  const markDone = useMarkOnboardingDone(organizationId, companyId)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("")
  const [error, setError] = useState<string | null>(null)

  const employeeProgress = useMemo(
    () =>
      (progress as QueryRows).filter(
        (row) => rowNumber(row as Record<string, unknown>, "employeeId", "employee_id") === employeeId,
      ),
    [progress, employeeId],
  )

  const assignment = useMemo(
    () =>
      employeeProgress.find(
        (row) => rowNumber(row as Record<string, unknown>, "templateItemId", "template_item_id") === 0,
      ) as Record<string, unknown> | undefined,
    [employeeProgress],
  )

  const templateId = assignment ? rowNumber(assignment, "templateId", "template_id") : 0

  const itemProgress = useMemo(() => {
    const items = (templateItems as QueryRows).filter(
      (row) => rowNumber(row as Record<string, unknown>, "templateId", "template_id") === templateId,
    )
    return items.map((item) => {
      const itemRow = item as Record<string, unknown>
      const itemId = rowId(itemRow)
      const prog = employeeProgress.find(
        (p) => rowNumber(p as Record<string, unknown>, "templateItemId", "template_item_id") === itemId,
      ) as Record<string, unknown> | undefined
      return { item: itemRow, prog }
    })
  }, [templateItems, templateId, employeeProgress])

  const assignmentStatus = String(assignment?.status ?? assignment?.Status ?? "")
  const isDone = assignmentStatus === "done"

  const run = async (fn: () => Promise<void>) => {
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : t("hr.onboarding.actionFailed", { defaultValue: "Action failed" }))
    }
  }

  if (!assignment) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t("hr.onboarding.unassigned", {
            defaultValue: "No onboarding checklist assigned. Choose a template to start hire onboarding.",
          })}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <Select value={selectedTemplateId} onValueChange={setSelectedTemplateId}>
            <SelectTrigger className="w-[220px]">
              <SelectValue
                placeholder={t("hr.onboarding.selectTemplate", {
                  defaultValue: "Select template",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {(templates as QueryRows).map((tpl) => {
                const row = tpl as Record<string, unknown>
                return (
                  <SelectItem key={String(row.id)} value={String(row.id)}>
                    {String(
                      row.name ??
                        t("hr.onboarding.templateFallback", {
                          defaultValue: "Template {{id}}",
                          id: String(row.id),
                        }),
                    )}
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            disabled={!selectedTemplateId || assignTemplate.isPending}
            onClick={() =>
              void run(() =>
                assignTemplate.mutateAsync({
                  employeeId,
                  templateId: Number(selectedTemplateId),
                }),
              )
            }
          >
            {t("hr.onboarding.assignTemplate", {
              defaultValue: "Assign template",
            })}
          </Button>
        </div>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  const completedItems = itemProgress.filter(({ prog }) =>
    String(prog?.status ?? prog?.Status ?? "") === "complete" ||
    prog?.completedAt != null ||
    prog?.completed_at != null,
  ).length

  return (
    <div className="space-y-3">
      <ProcessCard>
        <ProcessGroup
          monogram="HR"
          tone={isDone ? "success" : "category-1"}
          title={t("hr.onboarding.statusLabel", { defaultValue: "Status:" })}
          summary={
            isDone
              ? t("hr.onboarding.status.complete", { defaultValue: "Complete" })
              : t("hr.onboarding.status.inProgress", {
                  defaultValue: "In progress",
                })
          }
          status={isDone ? "done" : "attention"}
          statusLabel={
            isDone
              ? t("hr.onboarding.status.complete", { defaultValue: "Complete" })
              : `${completedItems}/${itemProgress.length}`
          }
          defaultOpen
          actions={
            !isDone ? (
              <Button
                size="sm"
                variant="outline"
                disabled={markDone.isPending}
                onClick={() => void run(() => markDone.mutateAsync(employeeId))}
              >
                {t("hr.onboarding.markDone", {
                  defaultValue: "Mark onboarding done",
                })}
              </Button>
            ) : undefined
          }
        >
          <ProcessBranch
            title={
              isDone
                ? t("hr.onboarding.status.complete", { defaultValue: "Complete" })
                : t("hr.onboarding.status.inProgress", { defaultValue: "In progress" })
            }
            summary={`${completedItems} of ${itemProgress.length}`}
          >
            {itemProgress.map(({ item, prog }) => {
              const itemId = rowId(item)
              const title = String(
                item.title ??
                  item.name ??
                  t("hr.onboarding.itemFallback", {
                    defaultValue: "Item {{id}}",
                    id: itemId,
                  }),
              )
              const required = Boolean(item.required)
              const complete =
                String(prog?.status ?? prog?.Status ?? "") === "complete" ||
                prog?.completedAt != null ||
                prog?.completed_at != null
              return (
                <ProcessStep
                  key={itemId}
                  icon={complete ? <CheckSquare /> : <ClipboardList />}
                  iconTone={complete ? "success" : required ? "warning" : "neutral"}
                  title={`${title}${required ? " *" : ""}`}
                  status={complete ? "done" : "attention"}
                  statusLabel={complete ? t("hr.onboarding.itemDone", { defaultValue: "Done" }) : "Pending"}
                  actions={
                    !complete ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isDone || completeItem.isPending}
                        onClick={() =>
                          void run(() =>
                            completeItem.mutateAsync({
                              employeeId,
                              templateItemId: itemId,
                            }),
                          )
                        }
                      >
                        {t("hr.onboarding.completeItem", {
                          defaultValue: "Complete",
                        })}
                      </Button>
                    ) : undefined
                  }
                />
              )
            })}
          </ProcessBranch>
        </ProcessGroup>
      </ProcessCard>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
