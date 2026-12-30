"use client"

import { useState } from "react"
import { WhatsAppGroupControls } from "./whatsapp-group-controls"
import { WhatsAppCreateGroup } from "./whatsapp-send"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { ProviderLogo } from "@lumiere/ui/components/provider-logo"
import { ArrowLeft, ChevronRight, Copy } from "lucide-react"
import { authorizedAccounts, reportLink, reportTemplate, type GroupPage, type MetaAccount, type MetaScope } from "@/lib/meta-whatsapp"

export function MetaWhatsAppPanel({ organizationId }: { organizationId: bigint }) {
  const { activeCompanyId, identity } = useErpSession()
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  if (!identity || !activeCompanyId || !Number.isSafeInteger(activeCompanyId)) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-8" />}>
        <ProviderLogo provider="whatsapp" />
        {t("messages.meta.trigger", { defaultValue: "Reporting links and API groups" })}
      </DialogTrigger>
      <ErpModalContent size="form">
        <ErpModalHeader>
          <DialogTitle className="flex items-center gap-2">
            <ProviderLogo provider="whatsapp" size="md" />
            {t("messages.meta.title", { defaultValue: "WhatsApp business numbers" })}
          </DialogTitle>
          <DialogDescription>
            {t("messages.meta.scope", { defaultValue: "Choose a business number for private register reports or check its API groups. Groups created in the phone app stay private." })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {open && <Accounts scope={{ organizationId: String(organizationId), companyId: String(activeCompanyId) }} actor={identity} />}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}

type ScopeProps = { scope: MetaScope; actor: string }

// Avoid cached group metadata across dialog sessions and permission changes.
const privateRead = { retry: false, gcTime: 0, refetchOnWindowFocus: false } as const

function Accounts({ scope, actor }: ScopeProps) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<MetaAccount | null>(null)
  const accounts = useQuery({
    ...privateRead,
    queryKey: ["whatsapp-accounts", actor, scope],
    queryFn: async ({ signal }) => {
      const result = await fetch("/api/messaging/whatsapp/accounts?" + new URLSearchParams(scope), { signal, cache: "no-store" })
      if (!result.ok) throw new Error("account_access")
      return authorizedAccounts(await result.json(), scope)
    },
  })
  if (accounts.isError) return (
    <div role="alert" className="space-y-3">
      <p>{t("messages.meta.accountError", { defaultValue: "Unable to verify WhatsApp access for this company." })}</p>
      <Button variant="outline" onClick={() => void accounts.refetch()}>{t("common.retry", { defaultValue: "Retry" })}</Button>
    </div>
  )
  if (!accounts.data) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  if (!accounts.data.length) return (
    <p className="text-sm">{t("messages.meta.emptyAccounts", { defaultValue: "No active business number is configured for this company. An administrator must connect the account and enable webhooks." })}</p>
  )
  const current = accounts.data.find(a => a.accountId === selected?.accountId &&
    a.phoneNumberId === selected.phoneNumberId && a.businessAccountId === selected.businessAccountId)
  if (current) return (
    <div className="space-y-3">
      <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>
        <ArrowLeft />{t("messages.meta.accounts", { defaultValue: "Business numbers" })}
      </Button>
      <BusinessNumber key={[actor, scope.organizationId, scope.companyId, current.accountId, current.phoneNumberId].join("/")} actor={actor} scope={scope} account={current} />
    </div>
  )
  return (
    <ul className="divide-y">
      {accounts.data.map(account => (
        <li key={account.accountId}>
          <Button className="w-full justify-between" variant="ghost" onClick={() => setSelected(account)}>
            {t("messages.meta.number", { defaultValue: "Phone number ID {{id}}", id: account.phoneNumberId })}
            <ChevronRight />
          </Button>
        </li>
      ))}
    </ul>
  )
}

type NumberProps = ScopeProps & { account: MetaAccount }

function BusinessNumber(props: NumberProps) {
  const { t } = useTranslation()
  const [action, setAction] = useState<"report" | "groups">()
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button variant={action === "report" ? "default" : "outline"} aria-pressed={action === "report"}
          onClick={() => setAction("report")}>
          {t("messages.meta.prepare", { defaultValue: "Create reporting link" })}
        </Button>
        <Button variant={action === "groups" ? "default" : "outline"} aria-pressed={action === "groups"}
          onClick={() => setAction("groups")}>
          {t("messages.meta.groups", { defaultValue: "Manage API groups" })}
        </Button>
      </div>
      {action === "report" && <ReportLink {...props} />}
      {action === "groups" && <Groups {...props} />}
    </div>
  )
}

function ReportLink({ actor, scope, account }: NumberProps) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<"copied" | "manual">()
  const number = useQuery({
    ...privateRead,
    queryKey: ["whatsapp-report-number", actor, scope, account.accountId, account.phoneNumberId],
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ ...scope, accountId: account.accountId })
      const result = await fetch("/api/messaging/whatsapp/report-number?" + query, { signal, cache: "no-store" })
      if (!result.ok) throw new Error("unverified")
      const { digits } = await result.json()
      return { digits: String(digits), url: reportLink(digits) }
    },
  })
  if (number.isError) return (
    <div role="alert" className="space-y-3">
      <p>{t("messages.meta.unverified", { defaultValue: "Could not verify this business number with Meta. Check the phone registration and access token." })}</p>
      <Button variant="outline" onClick={() => void number.refetch()}>{t("common.retry", { defaultValue: "Retry" })}</Button>
    </div>
  )
  if (!number.data) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  const { digits, url } = number.data
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setStatus("copied")
    } catch {
      setStatus("manual")
    }
  }
  return (
    <div className="space-y-3 text-sm">
      <p>{t("messages.meta.share", { defaultValue: "Pin this link in the managers’ chat. It opens a private draft to +{{digits}}. Managers replace the placeholders and press Send in WhatsApp.", digits })}</p>
      <p className="rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding)">{reportTemplate}</p>
      <p>{t("messages.meta.privacy", { defaultValue: "Anyone with the link can contact this number. Check webhook setup and verify each manager’s phone in CRM before relying on reports." })}</p>
      <input className="w-full rounded-md border bg-background px-3 py-2" readOnly value={url}
        onFocus={event => event.currentTarget.select()}
        aria-label={t("messages.meta.link", { defaultValue: "Reporting link" })} />
      <Button variant="outline" onClick={() => void copy()}>
        <Copy />{t("messages.meta.copy", { defaultValue: "Copy reporting link" })}
      </Button>
      {status && <p role="status">{status === "copied"
        ? t("messages.meta.copied", { defaultValue: "Link copied. Nothing was sent." })
        : t("messages.meta.manual", { defaultValue: "Select and copy the link above." })}</p>}
    </div>
  )
}

function Groups({ actor, scope, account }: NumberProps) {
  const { t } = useTranslation()
  const [history, setHistory] = useState<string[]>([])
  const after = history.at(-1)
  const page = useQuery({
    ...privateRead,
    queryKey: ["whatsapp-groups", actor, scope, account.accountId, after],
    queryFn: async ({ signal }): Promise<GroupPage> => {
      const query = new URLSearchParams({ ...scope, accountId: account.accountId })
      if (after) query.set("after", after)
      const result = await fetch("/api/messaging/whatsapp/groups?" + query, { signal, cache: "no-store" })
      const data = await result.json()
      if (!result.ok) throw new Error(data.error)
      return data
    },
  })
  // Revocation and existing history stay accessible if SDK discovery fails.
  const controls = (
    <WhatsAppGroupControls actor={actor} scope={{ ...scope, accountId: account.accountId }}
      createAction={page.isSuccess && (
        <WhatsAppCreateGroup organizationId={scope.organizationId} companyId={scope.companyId} accountId={account.accountId} />
      )}
      groups={page.isError ? [] : page.data?.groups ?? []} refresh={() => void page.refetch()} />
  )
  if (page.isError) {
    const errors: Record<string, string> = {
      denied: t("messages.meta.denied", { defaultValue: "Your access to this business number has changed." }),
      unconfigured: t("messages.meta.unconfigured", { defaultValue: "The server needs a Meta token for this business number." }),
      credentials: t("messages.meta.credentials", { defaultValue: "The Meta token has expired or is invalid." }),
      ineligible: t("messages.meta.ineligible", { defaultValue: "Meta has not enabled the Groups API for this number. Check its Official Business Account status." }),
      permissions: t("messages.meta.permissions", { defaultValue: "Meta denied access. Check this app’s WhatsApp permissions." }),
      rate_limited: t("messages.meta.limit", { defaultValue: "Meta’s request limit was reached. Try again later." }),
    }
    return (
      <div className="space-y-3">
        <p role="alert">{errors[page.error.message] ?? t("messages.meta.unavailable", { defaultValue: "Unable to retrieve the group list from Meta." })}</p>
        {controls}
      </div>
    )
  }
  if (!page.data) return <div><p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>{controls}</div>
  const next = page.data.after
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">{t("messages.meta.discovery", { defaultValue: "Choose which API groups can share new verified text reports with this company. Earlier WhatsApp history stays in WhatsApp." })}</p>
      {page.data.groups.length === 0 && <p>{t("messages.meta.noGroups", { defaultValue: "Meta returned no active groups." })}</p>}
      {controls}
      <div className="flex gap-2">
        {after && <Button variant="outline" onClick={() => setHistory(history.slice(0, -1))}>{t("common.previous", { defaultValue: "Previous" })}</Button>}
        {next && !history.includes(next) && <Button variant="outline" onClick={() => setHistory([...history, next])}>{t("common.next", { defaultValue: "Next" })}</Button>}
      </div>
    </div>
  )
}
