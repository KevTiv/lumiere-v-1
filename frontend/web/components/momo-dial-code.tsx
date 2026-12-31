"use client"

import { useEffect, useId, useMemo, useState } from "react"
import { CheckIcon, CopyIcon, PhoneIcon, Smartphone } from "lucide-react"

import { useTranslation } from "@lumiere/i18n"
import { useMobileMoneyConnections, type MobileMoneyConnectionView } from "@lumiere/query-hooks/hooks/accounting"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  buildMomoDialCode,
  dialableWallets,
  walletIdentifierKind,
  walletsForRegisterMethod,
  type MomoIdentifierKind,
} from "@/lib/momo-dial-code"

/** The code itself, or the one thing to correct before it can be dialled. */
export function MomoDialCodePanel({
  identifierKind,
  identifier,
  amount,
  payeeName,
}: {
  identifierKind: MomoIdentifierKind
  identifier: string
  amount: string | number
  payeeName?: string | null
}) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const result = buildMomoDialCode({ identifierKind, identifier, amount })

  if (!result.ok) {
    return (
      <p role="status" className="rounded-(--panel-radius) border border-dashed p-(--panel-padding) text-sm text-muted-foreground">
        {result.reason === "amount"
          ? t("accounting.momoDial.needAmount")
          : result.reason === "phone"
            ? t("accounting.momoDial.needPhone")
            : t("accounting.momoDial.needMerchant")}
      </p>
    )
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.code)
      setCopied(result.code)
      setCopyFailed(false)
    } catch {
      setCopyFailed(true)
    }
  }

  return (
    <div className="space-y-3 rounded-(--panel-radius) border bg-muted/20 p-(--panel-padding)" data-testid="momo-dial-code">
      <div className="text-center">
        <p className="text-xs text-muted-foreground">{t("accounting.momoDial.dialThis")}</p>
        <p className="mt-1 select-all break-all font-mono text-xl font-semibold" dir="ltr">{result.code}</p>
        {payeeName ? (
          <p className="mt-1 text-xs text-muted-foreground">{t("accounting.momoDial.checkName", { name: payeeName })}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          {copied === result.code ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
          {copied === result.code ? t("accounting.momoDial.copied") : t("accounting.momoDial.copy")}
        </Button>
        <a href={result.telHref} className={buttonVariants({ size: "sm", variant: "outline", className: "md:hidden" })}>
          <PhoneIcon data-icon="inline-start" />
          {t("accounting.momoDial.openDialler")}
        </a>
      </div>
      {copyFailed ? <p role="alert" className="text-center text-xs text-destructive">{t("accounting.momoDial.copyFailed")}</p> : null}
      <p className="text-xs text-muted-foreground">{t("accounting.momoDial.pinHint")}</p>
    </div>
  )
}

function WalletSelect({
  id,
  wallets,
  value,
  onChange,
}: {
  id: string
  wallets: readonly MobileMoneyConnectionView[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>
        {wallets.map((wallet) => (
          <SelectItem key={wallet.id} value={String(wallet.id)}>
            {wallet.displayName} · {wallet.displayNumber}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export interface MomoDialDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  companyId: number
  /** `collect`: a customer pays one of our wallets. `pay`: we pay a supplier. */
  direction: "collect" | "pay"
  defaultAmount?: string
  /** Opens the normal payment form. Dialling alone records nothing. */
  onRecordPayment?: () => void
}

export function MomoDialDialog({
  open,
  onOpenChange,
  companyId,
  direction,
  defaultAmount = "",
  onRecordPayment,
}: MomoDialDialogProps) {
  const { t } = useTranslation()
  const fieldId = useId()
  const collect = direction === "collect"
  const connections = useMobileMoneyConnections(companyId, open && collect)
  const wallets = useMemo(() => dialableWallets(connections.data), [connections.data])
  const [walletId, setWalletId] = useState("")
  const [amount, setAmount] = useState(defaultAmount)
  const [payeeKind, setPayeeKind] = useState<MomoIdentifierKind>("merchant_code")
  const [payee, setPayee] = useState("")

  useEffect(() => {
    if (!open) return
    setAmount(defaultAmount)
    setPayee("")
    setPayeeKind("merchant_code")
    setWalletId("")
    // A balance refresh must not overwrite an amount being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const wallet = wallets.find(({ id }) => String(id) === walletId) ?? wallets[0]
  const ready = !collect || wallet != null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ErpModalContent size="confirmation">
        <ErpModalHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="size-4" />
            {collect ? t("accounting.momoDial.collectTitle") : t("accounting.momoDial.payTitle")}
          </DialogTitle>
          <DialogDescription>
            {collect ? t("accounting.momoDial.collectDescription") : t("accounting.momoDial.payDescription")}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody className="space-y-4">
          {collect && connections.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : collect && connections.isError ? (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{t("accounting.momoDial.walletsFailed")}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void connections.refetch()}>{t("common.retry")}</Button>
            </div>
          ) : !ready ? (
            <p className="text-sm text-muted-foreground">{t("accounting.momoDial.noWallet")}</p>
          ) : (
            <>
              {collect ? (
                wallets.length > 1 ? (
                  <div className="space-y-1.5">
                    <label htmlFor={`${fieldId}-wallet`} className="text-sm font-medium">{t("accounting.momoDial.wallet")}</label>
                    <WalletSelect id={`${fieldId}-wallet`} wallets={wallets} value={String(wallet.id)} onChange={setWalletId} />
                  </div>
                ) : null
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor={`${fieldId}-kind`} className="text-sm font-medium">{t("accounting.momoDial.payTo")}</label>
                    <Select value={payeeKind} onValueChange={(value) => { setPayeeKind(value === "msisdn" ? "msisdn" : "merchant_code"); setPayee("") }}>
                      <SelectTrigger id={`${fieldId}-kind`} className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="merchant_code">{t("accounting.momoDial.merchantCode")}</SelectItem>
                        <SelectItem value="msisdn">{t("accounting.momoDial.phoneNumber")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor={`${fieldId}-payee`} className="text-sm font-medium">
                      {payeeKind === "merchant_code" ? t("accounting.momoDial.merchantCode") : t("accounting.momoDial.phoneNumber")}
                    </label>
                    <Input
                      id={`${fieldId}-payee`} type="tel" autoComplete="off" value={payee}
                      placeholder={payeeKind === "merchant_code" ? "123456" : "0788 123 456"}
                      onChange={(event) => setPayee(event.target.value)}
                    />
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <label htmlFor={`${fieldId}-amount`} className="text-sm font-medium">{t("accounting.momoDial.amount")}</label>
                <Input id={`${fieldId}-amount`} inputMode="numeric" autoComplete="off" value={amount} onChange={(event) => setAmount(event.target.value)} />
              </div>
              <MomoDialCodePanel
                identifierKind={collect ? walletIdentifierKind(wallet) : payeeKind}
                identifier={collect ? wallet.displayNumber : payee}
                amount={amount}
                payeeName={collect ? wallet.accountHolderName : undefined}
              />
            </>
          )}
        </ErpModalBody>
        <ErpModalFooter className="gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
          {ready && onRecordPayment ? (
            <Button type="button" onClick={() => { onOpenChange(false); onRecordPayment() }}>{t("accounting.momoDial.record")}</Button>
          ) : null}
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

/** Shown under the chosen register method; silent when no matching wallet exists. */
export function RegisterMomoDialCode({ companyId, methodLabel, amount }: { companyId: number; methodLabel: string; amount: number }) {
  const { t } = useTranslation()
  const fieldId = useId()
  const connections = useMobileMoneyConnections(companyId)
  const wallets = walletsForRegisterMethod(dialableWallets(connections.data), methodLabel)
  const [walletId, setWalletId] = useState("")
  const wallet = wallets.find(({ id }) => String(id) === walletId) ?? wallets[0]
  if (!wallet) return null
  return (
    <div className="space-y-2">
      {wallets.length > 1 ? (
        <>
          <label htmlFor={fieldId} className="text-sm font-medium">{t("accounting.momoDial.wallet")}</label>
          <WalletSelect id={fieldId} wallets={wallets} value={String(wallet.id)} onChange={setWalletId} />
        </>
      ) : null}
      <MomoDialCodePanel
        identifierKind={walletIdentifierKind(wallet)}
        identifier={wallet.displayNumber}
        amount={amount}
        payeeName={wallet.accountHolderName}
      />
    </div>
  )
}
