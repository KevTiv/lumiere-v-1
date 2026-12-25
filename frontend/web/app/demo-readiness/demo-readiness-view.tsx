"use client"

import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"

export type DemoReadinessResult =
  | { resource: string; kind: "httpError"; status: number; ready: false }
  | { resource: string; kind: "unexpected"; ready: false }
  | { resource: string; kind: "rows"; count: number; ready: true }
  | { resource: string; kind: "empty"; ready: false }
  | { resource: string; kind: "unavailable"; ready: false }

export interface DemoReadinessCheck {
  name: string
  href: string
  results: DemoReadinessResult[]
}

export function DemoReadinessView({ checks }: { checks: DemoReadinessCheck[] }) {
  const { t } = useTranslation()

  const formatResult = (result: DemoReadinessResult) => {
    switch (result.kind) {
      case "httpError":
        return t("demo.readiness.queryFailed", { status: result.status })
      case "unexpected":
        return t("demo.readiness.unexpectedResponse")
      case "rows":
        return t("demo.readiness.rowsReturned", { count: result.count })
      case "empty":
        return t("demo.readiness.emptyState")
      case "unavailable":
        return t("demo.readiness.queryUnavailable")
    }
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-6 py-10">
      <Link
        className="inline-flex items-center text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        href="/overview"
      >
        ← {t("common.backToWorkspace")}
      </Link>
      <header className="space-y-2 border-b border-border pb-5">
        <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
          {t("demo.readiness.eyebrow")}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">{t("demo.readiness.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("demo.readiness.liveReadsNote")}</p>
        <p className="text-sm text-muted-foreground">{t("demo.readiness.syntheticNote")}</p>
      </header>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {checks.map((check) => (
          <section
            key={check.name}
            className="rounded-(--panel-radius) border border-border bg-card p-4 text-card-foreground shadow-2xs"
          >
            <Link
              className="font-semibold text-foreground transition-colors hover:text-primary hover:underline underline-offset-4"
              href={check.href}
            >
              {check.name}
            </Link>
            <ul className="mt-3 divide-y divide-divider text-sm">
              {check.results.map((result) => (
                <li key={result.resource} className="py-2 first:pt-0 last:pb-0">
                  <span className="block font-mono text-xs text-muted-foreground">{result.resource}</span>
                  <span className={result.ready ? "text-foreground" : "font-medium text-warning"}>
                    {formatResult(result)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  )
}
