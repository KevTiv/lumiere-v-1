"use client"

import Link from "next/link"
import { Lock } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { buttonVariants } from "@lumiere/ui/components/button"

export default function FirstOrgUnavailablePage() {
  const { t } = useTranslation()

  return (
    <main className="mx-auto flex min-h-screen max-w-xl items-center justify-center px-6 py-16">
      <section className="w-full space-y-4 rounded-(--panel-radius) border border-border bg-card p-8 text-card-foreground shadow-sm">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <Lock className="size-3.5 text-primary" aria-hidden="true" />
          {t("workspaceShell.firstOrgUnavailable.eyebrow")}
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold tracking-tight">
            {t("workspaceShell.firstOrgUnavailable.title")}
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t("workspaceShell.firstOrgUnavailable.description")}
          </p>
        </div>
        <div className="pt-1">
          <Link href="/accounting" className={buttonVariants({ size: "sm" })}>
            {t("common.returnToFinance")}
          </Link>
        </div>
      </section>
    </main>
  )
}
