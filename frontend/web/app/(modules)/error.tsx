"use client"

import Link from "next/link"
import { AlertCircle, RefreshCw } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button, buttonVariants } from "@lumiere/ui/components/button"

/**
 * Module-level error boundary. A module page that cannot load its critical
 * resources (denied or unavailable) fails closed on the server; this keeps the
 * shell and gives the operator a recovery path instead of a bare application error.
 */
export default function ModuleError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useTranslation()

  return (
    <div className="mx-auto flex max-w-xl items-center justify-center px-6 py-16" data-testid="module-load-error">
      <section
        className="w-full space-y-4 rounded-(--panel-radius) border border-destructive/30 bg-card p-6 text-card-foreground shadow-sm"
        role="alert"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive">
            <AlertCircle className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight">{t("workspaceShell.moduleError.title")}</h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t("workspaceShell.moduleError.description")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => reset()}
            data-testid="module-load-error-retry"
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("common.tryAgain")}
          </Button>
          <Link href="/overview" className={buttonVariants({ size: "sm" })}>
            {t("common.returnToOverview")}
          </Link>
        </div>
      </section>
    </div>
  )
}
