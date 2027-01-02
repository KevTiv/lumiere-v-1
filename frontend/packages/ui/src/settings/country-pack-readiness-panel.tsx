"use client"

import { useMemo } from "react"
import { Globe } from "lucide-react"

import { useTranslation } from "@lumiere/i18n"
import type {
  CompanyCountryPackRow,
  CountryPackDefinitionRow,
} from "@lumiere/query-hooks/hooks/organization-company"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "../components/process-tree"
import type { ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "../pages/module-data-notice"

import {
  countryPackReadiness,
  type CountryPackActivationBlock,
} from "./country-pack-readiness"

export interface CountryPackReadinessPanelProps {
  definitions: CountryPackDefinitionRow[]
  activations: CompanyCountryPackRow[]
  companyCountryCode?: string | null
  dataState?: ModuleDataState
  isPending?: boolean
  now?: Date
  title?: string
  description?: string
  onEnabledChange: (packKey: string, enabled: boolean) => void | Promise<void>
}

function effectiveDateLabel(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : "—"
}

function blockLabel(
  block: CountryPackActivationBlock,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  switch (block) {
    case "review_required":
      return t("settings.organization.countryPacks.blocked.reviewRequired")
    case "inactive":
      return t("settings.organization.countryPacks.blocked.inactive")
    case "not_yet_effective":
      return t("settings.organization.countryPacks.blocked.notYetEffective")
    case "expired":
      return t("settings.organization.countryPacks.blocked.expired")
    case "invalid_effective_window":
      return t(
        "settings.organization.countryPacks.blocked.invalidEffectiveWindow",
      )
    case "version_mismatch":
      return t("settings.organization.countryPacks.blocked.versionMismatch")
    case "not_accepted":
      return t("settings.organization.countryPacks.blocked.notAccepted")
  }
}

export function CountryPackReadinessPanel({
  definitions,
  activations,
  companyCountryCode,
  dataState = { status: "ready" },
  isPending = false,
  now,
  title,
  description,
  onEnabledChange,
}: CountryPackReadinessPanelProps) {
  const { t } = useTranslation()
  const rows = useMemo(
    () => countryPackReadiness(definitions, activations, now),
    [activations, definitions, now],
  )
  const normalizedCompanyCountry =
    companyCountryCode?.trim().toUpperCase() ?? ""

  const cardTitle = title ?? t("settings.organization.countryPacks.cardTitle")
  const cardDescription =
    description ?? t("settings.organization.countryPacks.cardDescription")
  const enabledCount = rows.filter((pack) => pack.enabled).length

  return (
    <ProcessCard testId="country-pack-readiness-panel">
      <ProcessGroup
        monogram="CP"
        tone={dataState.status !== "ready" ? "warning" : enabledCount > 0 ? "success" : "category-1"}
        title={cardTitle}
        summary={cardDescription}
        status={
          dataState.status === "loading"
            ? "running"
            : dataState.status !== "ready"
              ? "unavailable"
              : enabledCount > 0
                ? "done"
                : "idle"
        }
        statusLabel={
          dataState.status === "ready"
            ? `${enabledCount}/${rows.length}`
            : undefined
        }
        defaultOpen
        bodyClassName="max-w-3xl space-y-3"
      >
        {dataState.status === "loading" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : dataState.status !== "ready" ? (
          <ModuleDataNotice state={dataState} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("settings.organization.countryPacks.emptyCatalog")}
          </p>
        ) : (
          <ProcessBranch
            title="Available packs"
            summary={`${enabledCount} of ${rows.length} enabled`}
          >
            {rows.map((pack) => {
              const countryMismatch = Boolean(
                normalizedCompanyCountry &&
                pack.countryCode &&
                normalizedCompanyCountry !== pack.countryCode,
              )
              const activationDisabled =
                isPending || (!pack.enabled && !pack.canActivate)
              const hasDetails = Boolean(
                pack.activationBlock ||
                pack.complianceEvidence.officialSources.length > 0 ||
                countryMismatch,
              )
              const metaSummary = [
                pack.countryCode,
                pack.region
                  ? t("settings.organization.countryPacks.regionLabel", {
                      region: pack.region,
                    })
                  : null,
                t("settings.organization.countryPacks.versionLabel", {
                  version: pack.version,
                }),
              ]
                .filter(Boolean)
                .join(" · ")

              return (
                <ProcessStep
                  key={pack.packKey}
                  icon={<Globe />}
                  iconTone={
                    pack.enabled
                      ? "success"
                      : pack.activationBlock
                        ? "warning"
                        : "category-1"
                  }
                  title={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>{pack.name}</span>
                      <Badge
                        variant={
                          pack.acceptanceStatus === "accepted"
                            ? "success"
                            : "secondary"
                        }
                      >
                        {t(
                          `settings.organization.countryPacks.acceptance.${pack.acceptanceStatus}`,
                          { defaultValue: pack.acceptanceStatus },
                        )}
                      </Badge>
                    </span>
                  }
                  detail={metaSummary}
                  status={
                    pack.enabled
                      ? "done"
                      : pack.activationBlock
                        ? "blocked"
                        : "idle"
                  }
                  statusLabel={
                    pack.enabled
                      ? t("settings.organization.countryPacks.enabled")
                      : t("settings.organization.countryPacks.disabled")
                  }
                  defaultOpen={hasDetails}
                  actions={
                    <Switch
                      checked={pack.enabled}
                      disabled={activationDisabled}
                      onCheckedChange={(checked) => {
                        if (checked && !pack.canActivate) return
                        void onEnabledChange(pack.packKey, checked)
                      }}
                      aria-label={t(
                        "settings.organization.countryPacks.toggleLabel",
                        { pack: pack.name },
                      )}
                    />
                  }
                >
                  <div className="space-y-2.5 text-xs">
                    <div className="space-y-0.5 text-muted-foreground">
                      <p>
                        {t(
                          "settings.organization.countryPacks.effectiveWindow",
                          {
                            from: effectiveDateLabel(pack.effectiveFrom),
                            to: effectiveDateLabel(pack.effectiveTo),
                          },
                        )}
                      </p>
                      <p>
                        {pack.pinnedPackVersion
                          ? t(
                              "settings.organization.countryPacks.pinnedVersion",
                              { version: pack.pinnedPackVersion },
                            )
                          : t("settings.organization.countryPacks.notPinned")}
                      </p>
                    </div>
                    {pack.activationBlock ? (
                      <p
                        className="rounded-(--panel-radius) bg-warning/10 px-3 py-2 text-xs text-warning"
                        data-testid={`country-pack-block-${pack.packKey}`}
                      >
                        {blockLabel(pack.activationBlock, t)}
                      </p>
                    ) : null}
                    {pack.complianceEvidence.officialSources.length > 0 ? (
                      <div
                        className="space-y-2 rounded-(--panel-radius) bg-muted/30 px-3 py-2 text-xs"
                        data-testid={`country-pack-evidence-${pack.packKey}`}
                      >
                        <p className="font-medium text-foreground">
                          {t(
                            "settings.organization.countryPacks.evidenceSummary",
                            {
                              date:
                                pack.complianceEvidence.lastReviewedOn ?? "—",
                              count:
                                pack.complianceEvidence.officialSources.length,
                            },
                          )}
                        </p>
                        <ul className="space-y-1 text-muted-foreground">
                          {pack.complianceEvidence.officialSources.map(
                            (source) => (
                              <li key={`${source.url}:${source.accessedOn}`}>
                                <a
                                  className="underline underline-offset-2"
                                  href={source.url}
                                  rel="noreferrer"
                                  target="_blank"
                                >
                                  {source.authority}: {source.title}
                                </a>
                              </li>
                            ),
                          )}
                        </ul>
                        {pack.complianceEvidence.confirmationRequired.length >
                        0 ? (
                          <p className="text-warning">
                            {t(
                              "settings.organization.countryPacks.decisionsRemaining",
                              {
                                count:
                                  pack.complianceEvidence.confirmationRequired
                                    .length,
                              },
                            )}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {countryMismatch ? (
                      <p className="text-xs text-warning">
                        {t(
                          "settings.organization.countryPacks.countryMismatch",
                          {
                            companyCountry: normalizedCompanyCountry,
                            packCountry: pack.countryCode,
                          },
                        )}
                      </p>
                    ) : null}
                  </div>
                </ProcessStep>
              )
            })}
          </ProcessBranch>
        )}
      </ProcessGroup>
    </ProcessCard>
  )
}
