"use client"

import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button, buttonVariants } from "@lumiere/ui/components/button"

export default function RootError({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  const { t } = useTranslation()
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-16 text-foreground">
      <section
        role="alert"
        aria-labelledby="root-error-title"
        className="w-full max-w-md space-y-5 rounded-(--panel-radius) border bg-card p-8 text-center shadow-xs"
      >
        <div className="space-y-2">
          <h1 id="root-error-title" className="text-2xl font-semibold tracking-tight">
            {t("common.errorPage.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("common.errorPage.description")}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <Button type="button" onClick={() => reset()}>
            {t("common.tryAgain")}
          </Button>
          <Link href="/overview" className={buttonVariants({ variant: "outline" })}>
            {t("common.backToOverview")}
          </Link>
        </div>
      </section>
    </main>
  )
}
