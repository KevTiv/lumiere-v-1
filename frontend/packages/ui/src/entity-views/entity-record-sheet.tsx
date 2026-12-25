"use client"

import Link from "next/link"
import { cn } from "../lib/utils"
import { ExternalLink } from "lucide-react"
import { Badge } from "../components/badge"
import { Button } from "../components/button"
import { modalRegionClass } from "../components/erp-modal-styles"
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "../components/sheet"
import { Tabs, TabsContent } from "../components/tabs"
import { ContextTabsList, ContextTabsTrigger } from "../components/context-tabs"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { RecordChatter } from "../crm-components/crm-record-chatter"
import { EntityDetail } from "./entity-detail"
import { RecordAuditTab } from "./record-audit-tab"
import type { EntityRecordSheetConfig } from "../lib/module-types"
import type { BadgeVariant } from "../lib/entity-view-types"
import { commitRecordListFor } from "../lib/record-list-context"
import { humanizeEnumValue, statusTone } from "../lib/entity-row-values"

interface EntityRecordSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  config: EntityRecordSheetConfig
  record: Record<string, unknown> | null
}

function resolveStatusValue(record: Record<string, unknown>, statusKey: string): string {
  const value = record[statusKey]
  if (value != null && typeof value === "object" && "tag" in value) {
    return String((value as { tag: string }).tag)
  }
  return value != null ? String(value) : ""
}

export function EntityRecordSheet({
  open,
  onOpenChange,
  config,
  record,
}: EntityRecordSheetProps) {
  const { t } = useTranslation()
  const title = record ? String(record[config.titleKey] ?? "") : ""
  const statusRaw =
    record && config.statusKey ? resolveStatusValue(record, config.statusKey) : ""
  const statusVariant: BadgeVariant =
    statusTone(statusRaw) ??
    (config.statusBadgeVariants?.[statusRaw] as BadgeVariant | undefined) ??
    "secondary"
  const statusLabel = config.statusBadgeLabels?.[statusRaw] ?? humanizeEnumValue(statusRaw)
  const { organizationId } = useErpSession()
  const discussionModel = config.discussion ? (config.discussion.resModel ?? config.auditTableName) : undefined
  const recordId = record ? String(record.id ?? record.Id ?? "") : ""
  const historyRecordId = record ? record.id ?? record.Id : undefined
  const showDiscussion = Boolean(discussionModel && organizationId && /^\d+$/.test(recordId))
  const openHref = record ? config.openHref?.(record) : undefined
  const actions = record
    ? typeof config.actions === "function"
      ? config.actions(record, () => onOpenChange(false))
      : config.actions
    : null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size={config.wide ? "review" : "record"} layout="bounded">
        {record && (
          <>
            <SheetHeader className={cn(modalRegionClass, "border-b border-border")}>
              <SheetTitle>{title}</SheetTitle>
            </SheetHeader>

            <SheetBody className={cn(modalRegionClass, "flex flex-col gap-(--section-gap)")}>
              {((config.statusKey && statusRaw) || actions || openHref) && (
                <div className="flex flex-col gap-2">
                  {config.statusKey && statusRaw ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge variant={statusVariant} className="max-w-full whitespace-normal">{statusLabel}</Badge>
                        {openHref && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="ms-auto shrink-0"
                            nativeButton={false}
                            render={<Link href={openHref} onClick={() => commitRecordListFor(openHref)} />}
                            data-testid="entity-record-sheet-open"
                          >
                            <ExternalLink className="size-4" />
                            {t("common.open")}
                          </Button>
                        )}
                      </div>
                      {actions && (
                        <div className="flex min-w-0 flex-wrap items-center gap-2 [&_button]:h-auto [&_button]:min-h-(--control-height-sm) [&_button]:max-w-full [&_button]:whitespace-normal">
                          {actions}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {actions && (
                        <div className="flex min-w-0 flex-wrap items-center gap-2 [&_button]:h-auto [&_button]:min-h-(--control-height-sm) [&_button]:max-w-full [&_button]:whitespace-normal">
                          {actions}
                        </div>
                      )}
                      {openHref && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="ms-auto shrink-0"
                          nativeButton={false}
                          render={<Link href={openHref} onClick={() => commitRecordListFor(openHref)} />}
                          data-testid="entity-record-sheet-open"
                        >
                          <ExternalLink className="size-4" />
                          {t("common.open")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <Tabs defaultValue="overview" className="flex min-w-0 flex-col gap-(--section-gap)">
                <ContextTabsList aria-label={t("common.recordViews")}>
                  <ContextTabsTrigger value="overview">{t("common.overview")}</ContextTabsTrigger>
                  {config.customTabs?.map((tab) => (
                    <ContextTabsTrigger
                      key={tab.id}
                      className="flex-none"
                      value={tab.id}
                      data-testid={`entity-record-sheet-tab-${tab.id}`}
                    >
                      {tab.label}
                    </ContextTabsTrigger>
                  ))}
                  {showDiscussion && (
                    <ContextTabsTrigger value="discussion" data-testid="entity-record-sheet-tab-discussion">
                      {t("common.discussion")}
                    </ContextTabsTrigger>
                  )}
                  <ContextTabsTrigger value="audit">{t("businessHistory.title")}</ContextTabsTrigger>
                </ContextTabsList>

                <TabsContent value="overview" className="min-w-0">
                  {config.overviewContent ? config.overviewContent(record) : <EntityDetail config={config.detailConfig} data={record} />}
                </TabsContent>

                {config.customTabs?.map((tab) => (
                  <TabsContent key={tab.id} value={tab.id} className="min-w-0">
                    {tab.content(record)}
                  </TabsContent>
                ))}

                {showDiscussion && discussionModel && organizationId ? (
                  <TabsContent value="discussion" className="min-w-0 space-y-(--group-gap)">
                    <RecordChatter
                      organizationId={organizationId}
                      resModel={discussionModel}
                      resId={BigInt(recordId)}
                      recordTitle={title}
                    />
                    {config.discussion?.attachments?.(record)}
                  </TabsContent>
                ) : null}

                <TabsContent value="audit" className="min-w-0">
                  {config.auditTableName ? (
                    <RecordAuditTab
                      tableName={config.auditTableName}
                      recordId={typeof historyRecordId === "string" || typeof historyRecordId === "number" || typeof historyRecordId === "bigint" ? historyRecordId : ""}
                      companyId={typeof record.companyId === "string" || typeof record.companyId === "number" || typeof record.companyId === "bigint" ? record.companyId : typeof record.company_id === "string" || typeof record.company_id === "number" || typeof record.company_id === "bigint" ? record.company_id : undefined}
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("businessHistory.notConfigured")}
                    </p>
                  )}
                </TabsContent>
              </Tabs>
            </SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
