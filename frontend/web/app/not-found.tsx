"use client"

import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { buttonVariants } from "@lumiere/ui/components/button"

export default function NotFound() {
  const { t } = useTranslation()
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-16 text-foreground">
      <section
        aria-labelledby="not-found-title"
        className="w-full max-w-md space-y-5 rounded-(--panel-radius) border bg-card p-8 text-center shadow-xs"
      >
        <p className="text-sm font-medium text-muted-foreground">404</p>
        <div className="space-y-2">
          <h1 id="not-found-title" className="text-2xl font-semibold tracking-tight">
            {t("common.notFoundPage.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("common.notFoundPage.description")}
          </p>
        </div>
        <div className="flex justify-center pt-1">
          <Link href="/overview" className={buttonVariants({ variant: "default" })}>
            {t("common.backToOverview")}
          </Link>
        </div>
      </section>
    </main>
  )
}
