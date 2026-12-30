"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import { useListViews, type ListTarget } from "../lib/list-view-sync"
import type { SavedTableFilter } from "../lib/entity-table-view"

export interface ListDraft {
  current: Omit<SavedTableFilter, "name">
  apply: (entry: SavedTableFilter) => void
  legacy?: SavedTableFilter[]
  summary: string
}

export function SyncNotice() {
  const sync = useListViews()
  const { t } = useTranslation()
  if (!sync) return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
      {sync.error ? (
        <span className="text-destructive">
          {sync.error === 409
            ? t("common.listToolbar.conflict", {
                defaultValue: "Another device changed these views. Refresh and review before saving again.",
              })
            : sync.error === 403 || sync.error === 401
              ? t("common.listToolbar.denied", {
                  defaultValue: "Access changed. Refresh to check your permissions.",
                })
              : t("common.listToolbar.failed", {
                  defaultValue: "Could not sync views. Your changes have not been confirmed.",
                })}
        </span>
      ) : sync.busy ? (
        t("common.loading", { defaultValue: "Loading…" })
      ) : sync.snapshot?.canSave ? (
        t("common.listToolbar.sync", {
          defaultValue: "Personal views sync across your devices for this company.",
        })
      ) : (
        t("common.listToolbar.readOnly", {
          defaultValue: "You can apply views. Saving personal views requires permission.",
        })
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-xs"
        disabled={sync.busy}
        onClick={sync.reload}
      >
        {t("common.refresh", { defaultValue: "Refresh" })}
      </Button>
    </div>
  )
}

export function ListDefaults({ draft, close }: { draft: ListDraft; close: () => void }) {
  const sync = useListViews()
  const { t } = useTranslation()
  const [audience, setAudience] = useState("")
  const [name, setName] = useState("")
  const [confirm, setConfirm] = useState<{
    revision: string
    action: "publish" | "clear"
    view?: SavedTableFilter
    summary?: string
  }>()
  const [message, setMessage] = useState("")
  if (!sync?.snapshot) return null
  const { targets, effective, views } = sync.snapshot
  const target = targets.find((item) => item.audience === audience)
  const label = (item: ListTarget) =>
    item.audience === "company"
      ? t("common.listToolbar.everyone", { defaultValue: "Everyone in this company" })
      : item.label
  const disabled = sync.busy || !!sync.error
  const apply = (entry: SavedTableFilter) => {
    draft.apply(entry)
    close()
  }
  const legacy = draft.legacy?.filter(
    (item) => !views.some((v) => v.name.toLowerCase() === item.name.toLowerCase()),
  )
  const pending = confirm && target?.revision === confirm.revision ? confirm : null
  const submit = async () => {
    if (!pending || !target) return
    if (await sync.save(target.audience, pending.view ? [pending.view] : [])) {
      setConfirm(undefined)
      setMessage(
        t("common.listToolbar.updated", {
          defaultValue: "Default updated. It takes effect the next time this list opens.",
        }),
      )
    }
  }
  return (
    <>
      {effective?.view && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm @min-[40rem]/tools:col-span-2">
          <span>
            {effective.audience === "company"
              ? t("common.listToolbar.companyDefault", { defaultValue: "Company default" })
              : t("common.listToolbar.roleDefault", { defaultValue: "Role default" })}
          </span>
          <strong className="font-medium">{effective.view.name}</strong>
          <Button type="button" size="sm" variant="outline" onClick={() => apply(effective.view!)}>
            {t("common.listToolbar.applyDefault", { defaultValue: "Apply default" })}
          </Button>
        </div>
      )}
      {!!legacy?.length && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2 text-xs @min-[40rem]/tools:col-span-2">
          <p>
            {t("common.listToolbar.legacy", {
              defaultValue: "On this browser only. Apply a view and save it to sync.",
            })}
          </p>
          {legacy.map((entry) => (
            <Button variant="outline" size="sm" type="button" key={entry.name} onClick={() => apply(entry)}>
              {entry.name}
            </Button>
          ))}
        </div>
      )}
      {targets.length > 0 && (
        <div className="space-y-2 border-t pt-3 @min-[40rem]/tools:col-span-2">
          <h3 className="text-sm font-semibold">
            {t("common.listToolbar.manage", {
              defaultValue: "Manage defaults for company {{company}}",
              company: sync.companyId,
            })}
          </h3>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 max-w-full gap-1 text-xs">
              {t("common.listToolbar.audience", { defaultValue: "Audience" })}
              <Select
                value={audience}
                disabled={disabled}
                onValueChange={(value) => {
                  const next = targets.find((item) => item.audience === value)
                  setAudience(next?.audience ?? "")
                  setName(next?.view?.name ?? "")
                  setConfirm(undefined)
                  setMessage("")
                }}
              >
                <SelectTrigger
                  aria-label={t("common.listToolbar.audience", { defaultValue: "Audience" })}
                  className="w-full min-w-0 bg-background"
                >
                  <SelectValue
                    placeholder={t("common.listToolbar.choose", { defaultValue: "Choose company or role" })}
                  >
                    {target ? label(target) : undefined}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {targets.map((item) => (
                    <SelectItem key={item.audience} value={item.audience}>
                      {label(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            {target && !pending && (
              <>
                <label className="grid min-w-0 gap-1 text-xs">
                  {t("common.listToolbar.defaultName", { defaultValue: "Default name" })}
                  <Input
                    className="bg-background"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value)
                      setMessage("")
                    }}
                    maxLength={60}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || !name.trim()}
                  onClick={() => {
                    setMessage("")
                    setConfirm({
                      revision: target.revision,
                      action: "publish",
                      summary: draft.summary,
                      view: { ...draft.current, name: name.trim() },
                    })
                  }}
                >
                  {t("common.listToolbar.setDefault", { defaultValue: "Use current view" })}
                </Button>
                {target.view && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() => {
                      setMessage("")
                      setConfirm({ revision: target.revision, action: "clear" })
                    }}
                  >
                    {t("common.listToolbar.removeDefault", { defaultValue: "Remove default" })}
                  </Button>
                )}
              </>
            )}
          </div>
          {target?.view && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>
                {t("common.listToolbar.existing", {
                  defaultValue: "Current default · {{name}}",
                  name: target.view.name,
                })}
              </span>
              <Button type="button" size="sm" variant="ghost" onClick={() => apply(target.view!)}>
                {t("common.listToolbar.applyDefault", { defaultValue: "Apply default" })}
              </Button>
            </div>
          )}
          {target && pending && (
            <div className="flex flex-wrap items-center gap-2 rounded-(--panel-radius) border bg-background p-(--panel-padding) text-sm">
              <div className="min-w-0 flex-1 basis-64">
                <p>
                  {pending.action === "publish"
                    ? t("common.listToolbar.publishPrompt", {
                        defaultValue: "Share “{{name}}” as the default for {{audience}}?",
                        name: pending.view?.name,
                        audience: label(target),
                      })
                    : t("common.listToolbar.clearPrompt", {
                        defaultValue: "Remove the default for {{audience}}?",
                        audience: label(target),
                      })}
                </p>
                {pending.view && <p className="mt-1 text-xs text-muted-foreground">{pending.summary}</p>}
              </div>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirm(undefined)}>
                {t("common.cancel", { defaultValue: "Cancel" })}
              </Button>
              <Button
                type="button"
                variant={pending.action === "clear" ? "destructive" : "default"}
                size="sm"
                disabled={disabled}
                onClick={submit}
              >
                {t("common.confirm", { defaultValue: "Confirm" })}
              </Button>
            </div>
          )}
          {message && (
            <p role="status" className="text-sm text-primary">
              {message}
            </p>
          )}
        </div>
      )}
    </>
  )
}
