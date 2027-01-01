"use client"

import { useMemo, useState, type ReactNode } from "react"
import { accountMoveState } from "@lumiere/erp-shared/state-registry"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Dialog,
  DialogTitle,
} from "@/components/ui/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ContextTabsList, ContextTabsTrigger } from "../components/context-tabs"
import {
  Search,
  Plus,
  Pencil,
  TrendingUp,
  TrendingDown,
  Wallet,
  CreditCard,
  PiggyBank,
  Receipt,
  Upload,
  Archive,
  ArchiveRestore,
} from "lucide-react"
import { cn } from "@/lib/utils"
import {
  accountTypeBadgeClass,
  accountTypeIconSurfaceClass,
  type AccountTypeGroup,
} from "../lib/theme-colors"
import type { AccountAccount } from "../lib/accounting-types"
import { useTranslation } from "@lumiere/i18n"
import { useCurrencyFormat } from "../lib/currency-context"
import { unwrapEntityValue } from "../lib/entity-row-values"
import { toast } from "sonner"
import { TablePager, usePagedRows } from "../components/table-pager"
import { ACCOUNT_PURPOSES, accountCreationValues, type AccountPurpose } from "./account-creation"

type DisplayGroup = AccountTypeGroup

const groupConfig: Record<
  DisplayGroup,
  { labelKey: string; icon: React.ReactNode; badgeClass: string; iconSurfaceClass: string }
> = {
  asset: {
    labelKey: "accounting.forms.newAccount.fields.options.asset",
    icon: <Wallet className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.asset,
    iconSurfaceClass: accountTypeIconSurfaceClass.asset,
  },
  liability: {
    labelKey: "accounting.forms.newAccount.fields.options.liability",
    icon: <CreditCard className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.liability,
    iconSurfaceClass: accountTypeIconSurfaceClass.liability,
  },
  equity: {
    labelKey: "accounting.forms.newAccount.fields.options.equity",
    icon: <PiggyBank className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.equity,
    iconSurfaceClass: accountTypeIconSurfaceClass.equity,
  },
  income: {
    labelKey: "accounting.forms.newAccount.fields.options.income",
    icon: <TrendingUp className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.income,
    iconSurfaceClass: accountTypeIconSurfaceClass.income,
  },
  expense: {
    labelKey: "accounting.forms.newAccount.fields.options.expense",
    icon: <Receipt className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.expense,
    iconSurfaceClass: accountTypeIconSurfaceClass.expense,
  },
  other: {
    labelKey: "accounting.forms.newAccount.fields.options.other",
    icon: <TrendingDown className="h-4 w-4" />,
    badgeClass: accountTypeBadgeClass.other,
    iconSurfaceClass: accountTypeIconSurfaceClass.other,
  },
}

function getDisplayGroup(account: AccountAccount): DisplayGroup {
  const group = String(unwrapEntityValue(account.internalGroup) ?? "")
  if (group === "Asset") return "asset"
  if (group === "Liability") return "liability"
  if (group === "Equity") return "equity"
  if (group === "Income") return "income"
  if (group === "Expense") return "expense"
  return "other"
}

function accountOpeningBalance(account: AccountAccount): number {
  return typeof account.openingBalance === "number" && Number.isFinite(account.openingBalance)
    ? account.openingBalance
    : 0
}

export interface ChartOfAccountsMoveLine {
  accountId?: unknown
  account_id?: unknown
  parentState?: unknown
  parent_state?: unknown
  debit?: unknown
  credit?: unknown
}

type PostedAccountActivity = { net: number; count: number }

function isPostedMoveLine(line: ChartOfAccountsMoveLine): boolean {
  const raw = line.parentState ?? line.parent_state
  const canonical = accountMoveState.id(raw)
  if (canonical !== undefined) return canonical === "Posted"
  const unwrapped = unwrapEntityValue(raw)
  return typeof unwrapped === "string" && unwrapped.trim().toLowerCase() === "posted"
}

function aggregatePostedMoveLines(
  moveLines: readonly ChartOfAccountsMoveLine[] | undefined,
): Map<string, PostedAccountActivity> {
  const activity = new Map<string, PostedAccountActivity>()
  if (!moveLines) return activity
  for (const line of moveLines) {
    if (!isPostedMoveLine(line)) continue
    const rawAccountId = unwrapEntityValue(line.accountId ?? line.account_id)
    if (rawAccountId == null || rawAccountId === "") continue
    const accountId = String(rawAccountId)
    const debit = Number(line.debit ?? 0)
    const credit = Number(line.credit ?? 0)
    const delta = (Number.isFinite(debit) ? debit : 0) - (Number.isFinite(credit) ? credit : 0)
    const existing = activity.get(accountId)
    if (existing) {
      existing.net += delta
      existing.count += 1
    } else {
      activity.set(accountId, { net: delta, count: 1 })
    }
  }
  return activity
}

/**
 * Debit-normal groups (assets, expenses) carry positive balances and
 * credit-normal groups (liabilities, equity, income) negative ones. Only a
 * balance on the wrong side is worth highlighting.
 */
function isAbnormalBalance(group: DisplayGroup, balance: number): boolean {
  if (group === "asset" || group === "expense") return balance < 0
  if (group === "liability" || group === "equity" || group === "income") return balance > 0
  return false
}

type TFunction = ReturnType<typeof useTranslation>["t"]

interface AccountsTableProps {
  accounts: AccountAccount[]
  postedActivityByAccountId: ReadonlyMap<string, PostedAccountActivity>
  t: TFunction
  onAccountClick?: (account: AccountAccount) => void
  onToggleDeprecated?: (account: AccountAccount) => void | Promise<void>
  onEdit?: (account: AccountAccount) => void | Promise<void>
}

function AccountsTable({ accounts, postedActivityByAccountId, t, onAccountClick, onToggleDeprecated, onEdit }: AccountsTableProps) {
  const { money: formatCurrency } = useCurrencyFormat()
  const accountsPager = usePagedRows(accounts)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  return (
    <>
      <Table pagination={false}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-20">{t("accounting.accounts.code")}</TableHead>
          <TableHead className="w-20">{t("accounting.accounts.name")}</TableHead>
          <TableHead className="w-20">{t("accounting.accounts.type")}</TableHead>
          <TableHead className="w-20">{t("accounting.accounts.balance")}</TableHead>
          <TableHead className="w-20">{t("accounting.accounts.status")}</TableHead>
          <TableHead className="w-20">{t("accounting.accounts.actions")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {accounts.length === 0 ? (
          <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">{t("accounting.accounts.noResults")}</TableCell></TableRow>
        ) : accountsPager.pageRows.map((account) => {
          const group = getDisplayGroup(account)
          const conf = groupConfig[group]
          const posted = postedActivityByAccountId.get(String(account.id))
          const postedLineCount = posted?.count ?? 0
          const balance = accountOpeningBalance(account) + (posted?.net ?? 0)
          return (
            <TableRow
              key={String(account.id)}
              className={onAccountClick ? "cursor-pointer hover:bg-muted/50" : undefined}
              onClick={onAccountClick ? () => onAccountClick(account) : undefined}
            >
              <TableCell className="font-mono font-medium">{account.code}</TableCell>
              <TableCell>
                <div className="flex items-center gap-2">
                  {onAccountClick ? (
                    <button
                      type="button"
                      className="-my-1.5 min-h-8 text-left font-medium underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={(event) => {
                        event.stopPropagation()
                        onAccountClick(account)
                      }}
                    >
                      {account.name}
                    </button>
                  ) : account.name}
                  {account.isBankAccount === true && <Badge variant="outline" className="text-xs">{t("accounting.accounts.badges.bank")}</Badge>}
                  {account.used === false && postedLineCount === 0 && <Badge variant="outline" className="text-xs text-muted-foreground">{t("accounting.accounts.badges.unused")}</Badge>}
                </div>
              </TableCell>
              <TableCell>
                <Badge className={cn("gap-1 border", conf.badgeClass)}>
                  {conf.icon}{t(conf.labelKey as any)}
                </Badge>
              </TableCell>
              <TableCell className={cn("font-medium tabular-nums", isAbnormalBalance(group, balance) && "text-destructive")}>
                {formatCurrency(balance)}
              </TableCell>
              <TableCell>
                <Badge variant={account.deprecated === true ? "secondary" : "default"}>
                  {account.deprecated === true ? t("accounting.accounts.badges.deprecated") : t("accounting.accounts.badges.active")}
                </Badge>
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  {onEdit ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      title={t("accounting.accounts.rowActions.edit", { defaultValue: "Edit account" })}
                      aria-label={t("accounting.accounts.rowActions.edit", { defaultValue: "Edit account" })}
                      data-testid={`account-edit-${String(account.id)}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        void onEdit(account)
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  ) : null}
                  {onToggleDeprecated ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      disabled={togglingId === String(account.id)}
                      title={account.deprecated === true
                        ? t("accounting.accounts.rowActions.reactivate", { defaultValue: "Reactivate account" })
                        : t("accounting.accounts.rowActions.deprecate", { defaultValue: "Deprecate account" })}
                      aria-label={account.deprecated === true
                        ? t("accounting.accounts.rowActions.reactivate", { defaultValue: "Reactivate account" })
                        : t("accounting.accounts.rowActions.deprecate", { defaultValue: "Deprecate account" })}
                      data-testid={`account-toggle-deprecated-${String(account.id)}`}
                      onClick={async (event) => {
                        event.stopPropagation()
                        setTogglingId(String(account.id))
                        try {
                          await onToggleDeprecated(account)
                        } finally {
                          setTogglingId(null)
                        }
                      }}
                    >
                      {account.deprecated === true ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                    </Button>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
      </Table>
      <TablePager {...accountsPager} />
    </>
  )
}

interface ChartOfAccountsViewProps {
  accounts: AccountAccount[]
  accountMoveLines?: readonly ChartOfAccountsMoveLine[]
  onCreate?: (data: Record<string, unknown>) => void | Promise<void>
  onImportAccountsCsv?: () => void
  /** Click account row to open GL move-line drilldown. */
  onAccountClick?: (account: AccountAccount) => void
  /**
   * When set, each row gets a deprecate / reactivate button. The caller owns confirmation,
   * the mutation and its toasts, and only passes this when the user may write accounts.
   */
  onToggleDeprecated?: (account: AccountAccount) => void | Promise<void>
  /**
   * When set, the row's edit button opens it for editing. The caller owns the form, the mutation
   * and its toasts, and only passes this when the user may write accounts.
   */
  onEdit?: (account: AccountAccount) => void | Promise<void>
  /** When set, shows a second top-level tab (e.g. account types & groups). */
  chartStructureContent?: ReactNode
}

export function ChartOfAccountsView({
  accounts,
  accountMoveLines,
  onCreate,
  onImportAccountsCsv,
  onAccountClick,
  onToggleDeprecated,
  onEdit,
  chartStructureContent,
}: ChartOfAccountsViewProps) {
  const { t } = useTranslation()
  const { money: formatCurrency } = useCurrencyFormat()
  const [searchQuery, setSearchQuery] = useState("")
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [newCode, setNewCode] = useState("")
  const [newName, setNewName] = useState("")
  const [newPurpose, setNewPurpose] = useState<AccountPurpose>("asset")
  const [newOpening, setNewOpening] = useState("")

  const postedActivityByAccountId = useMemo(
    () => aggregatePostedMoveLines(accountMoveLines),
    [accountMoveLines],
  )

  const accountBalance = (account: AccountAccount) =>
    accountOpeningBalance(account) + (postedActivityByAccountId.get(String(account.id))?.net ?? 0)

  const filtered = accounts.filter((a) =>
    String(a.name ?? "").toLowerCase().includes(searchQuery.toLowerCase()) ||
    String(a.code ?? "").includes(searchQuery)
  )

  const byGroup = (g: DisplayGroup) => accounts.filter((a) => getDisplayGroup(a) === g)

  const totals = {
    asset: byGroup("asset").reduce((s, a) => s + accountBalance(a), 0),
    liability: byGroup("liability").reduce((s, a) => s + accountBalance(a), 0),
    equity: byGroup("equity").reduce((s, a) => s + accountBalance(a), 0),
    income: byGroup("income").reduce((s, a) => s + accountBalance(a), 0),
    expense: byGroup("expense").reduce((s, a) => s + accountBalance(a), 0),
    other: byGroup("other").reduce((s, a) => s + accountBalance(a), 0),
  }

  const tabGroups: { value: string; label: string; accounts: AccountAccount[] }[] = [
    { value: "all", label: t("accounting.accounts.all"), accounts: filtered },
    { value: "asset", label: t("accounting.forms.newAccount.fields.options.asset"), accounts: byGroup("asset") },
    { value: "liability", label: t("accounting.forms.newAccount.fields.options.liability"), accounts: byGroup("liability") },
    { value: "equity", label: t("accounting.forms.newAccount.fields.options.equity"), accounts: byGroup("equity") },
    { value: "income", label: t("accounting.forms.newAccount.fields.options.income"), accounts: byGroup("income") },
    { value: "expense", label: t("accounting.forms.newAccount.fields.options.expense"), accounts: byGroup("expense") },
  ]

  const main = (
    <div className="space-y-(--group-gap)">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-(--section-gap)">
        {(["asset", "liability", "equity", "income", "expense"] as DisplayGroup[]).map((g) => {
          const conf = groupConfig[g]
          return (
            <Card key={g}><CardContent>
              <div className="flex items-center gap-3">
                <div className={cn("p-2 rounded-lg", conf.iconSurfaceClass)}>{conf.icon}</div>
                <div>
                  <p className="text-xs text-muted-foreground">{t(conf.labelKey as any)}</p>
                  <p className="text-xl font-bold">{formatCurrency(totals[g])}</p>
                </div>
              </div>
            </CardContent></Card>
          )
        })}
      </div>

      {/* Table */}
      <Card>
        <CardHeader className="pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{t("accounting.accounts.title")}</CardTitle>
            <div className="flex flex-wrap gap-2">
              {onImportAccountsCsv ? (
                <Button type="button" variant="outline" onClick={onImportAccountsCsv} className="gap-2">
                  <Upload className="h-4 w-4" />
                  {t("accounting.csvImport.toolbarAccounts")}
                </Button>
              ) : null}
              <Button disabled={!onCreate} onClick={() => setShowCreateModal(true)} className="gap-2">
                <Plus className="h-4 w-4" />
                {t("accounting.actions.newAccount")}
              </Button>
            </div>
          </div>
          <div className="relative mt-4 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder={t("accounting.accounts.searchPlaceholder")} value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-10" />
          </div>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="all" className={"flex flex-col"}>
            <TabsList className="mb-4">
              {tabGroups.map(({ value, label, accounts: tabAccounts }) => (
                <TabsTrigger key={value} value={value}>
                  {label} ({tabAccounts.length})
                </TabsTrigger>
              ))}
            </TabsList>
            {tabGroups.map(({ value, accounts: tabAccounts }) => (
              <TabsContent key={value} value={value}>
                <AccountsTable accounts={tabAccounts} postedActivityByAccountId={postedActivityByAccountId} t={t} onAccountClick={onAccountClick} onToggleDeprecated={onToggleDeprecated} onEdit={onEdit} />
              </TabsContent>
            ))}
          </Tabs>
        </CardContent>
      </Card>

      {/* Create Account Dialog */}
      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <ErpModalContent size="form">
          <ErpModalHeader><DialogTitle>{t("accounting.forms.newAccount.createTitle")}</DialogTitle></ErpModalHeader>
          <ErpModalBody>
              <div className="grid gap-(--section-gap) sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="coa-create-code">{t("accounting.forms.newAccount.fields.code")}</Label>
                  <Input
                    id="coa-create-code"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    placeholder={t("accounting.forms.newAccount.fields.codePlaceholder")}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="coa-create-purpose">{t("accounting.accounts.create.purpose", { defaultValue: "Account purpose" })}</Label>
                  <Select value={newPurpose} onValueChange={(value) => {
                    const purpose = ACCOUNT_PURPOSES.find((candidate) => candidate.value === value)
                    if (purpose) setNewPurpose(purpose.value)
                  }}>
                    <SelectTrigger id="coa-create-purpose">
                      <SelectValue placeholder={t("accounting.forms.newAccount.fields.accountTypePlaceholder")} />
                    </SelectTrigger>
                    <SelectContent>
                      {ACCOUNT_PURPOSES.map((purpose) => (
                        <SelectItem key={purpose.value} value={purpose.value}>
                          {t(`accounting.accounts.create.purposes.${purpose.value}`, { defaultValue: purpose.label })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {newPurpose === "receivable" || newPurpose === "payable" || newPurpose === "liquidity"
                      ? t("accounting.accounts.create.reconciliationEnabled", { defaultValue: "Reconciliation will be enabled for this account." })
                      : t("accounting.accounts.create.classificationSaved", { defaultValue: "This purpose sets the account classification when it is created." })}
                  </p>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="coa-create-name">{t("accounting.forms.newAccount.fields.name")}</Label>
                <Input
                  id="coa-create-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t("accounting.forms.newAccount.fields.namePlaceholder")}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="coa-create-opening">{t("accounting.forms.newAccount.fields.openingBalance")}</Label>
                <Input
                  id="coa-create-opening"
                  type="number"
                  value={newOpening}
                  onChange={(e) => setNewOpening(e.target.value)}
                  placeholder={t("accounting.forms.newAccount.fields.openingBalancePlaceholder")}
                />
              </div>
          </ErpModalBody>
          <ErpModalFooter>
            <Button
              variant="outline"
              disabled={isCreating || !onCreate}
              onClick={() => setShowCreateModal(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={isCreating || !onCreate || !newCode.trim() || !newName.trim()}
              onClick={async () => {
                setIsCreating(true)
                try {
                  await onCreate?.(accountCreationValues({ code: newCode, name: newName, purpose: newPurpose, openingBalance: newOpening }))
                  setNewCode("")
                  setNewName("")
                  setNewPurpose("asset")
                  setNewOpening("")
                  setShowCreateModal(false)
                  toast.success(t("common.formSubmit.saved"))
                } catch (e) {
                  const message =
                    e instanceof Error && e.message.trim() !== ""
                      ? e.message
                      : t("common.formSubmit.failed")
                  toast.error(message)
                } finally {
                  setIsCreating(false)
                }
              }}
            >
              {t("accounting.forms.newAccount.submitLabel")}
            </Button>
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </div>
  )

  if (chartStructureContent) {
    return (
      <Tabs defaultValue="accounts" className="flex flex-col gap-(--group-gap)">
        <ContextTabsList>
          <ContextTabsTrigger value="accounts">{t("accounting.accounts.coasTab")}</ContextTabsTrigger>
          <ContextTabsTrigger value="structure">{t("accounting.chartStructure.tabLabel")}</ContextTabsTrigger>
        </ContextTabsList>
        <TabsContent value="accounts" className="mt-0">
          {main}
        </TabsContent>
        <TabsContent value="structure" className="mt-0">
          {chartStructureContent}
        </TabsContent>
      </Tabs>
    )
  }

  return main
}
