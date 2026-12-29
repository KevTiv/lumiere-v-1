"use client"

import Image from "next/image"
import Link from "next/link"
import { ArrowRight, BarChart3, Boxes, CheckCircle2, Layers, ShieldCheck } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { buttonVariants } from "@lumiere/ui/components/button"

const CAPABILITY_KEYS = [
  {
    icon: BarChart3,
    titleKey: "workspaceShell.landing.capabilities.financeTitle",
    descriptionKey: "workspaceShell.landing.capabilities.financeDescription",
  },
  {
    icon: Boxes,
    titleKey: "workspaceShell.landing.capabilities.commerceTitle",
    descriptionKey: "workspaceShell.landing.capabilities.commerceDescription",
  },
  {
    icon: Layers,
    titleKey: "workspaceShell.landing.capabilities.operationsTitle",
    descriptionKey: "workspaceShell.landing.capabilities.operationsDescription",
  },
  {
    icon: ShieldCheck,
    titleKey: "workspaceShell.landing.capabilities.aiTitle",
    descriptionKey: "workspaceShell.landing.capabilities.aiDescription",
  },
] as const

export function LandingActions({ authenticated }: { authenticated: boolean }) {
  const { t } = useTranslation()

  if (authenticated) {
    return (
      <Link href="/overview" className={buttonVariants({ size: "lg" })}>
        {t("common.openDashboard")}
      </Link>
    )
  }

  return (
    <>
      <Link href="/sign-in" className={buttonVariants({ size: "lg" })}>
        {t("auth.signIn.submit")}
      </Link>
      <Link
        href="/sign-up"
        className={buttonVariants({ variant: "outline", size: "lg" })}
      >
        {t("auth.signUp.submit")}
      </Link>
    </>
  )
}

export function LandingPageContent({ authenticated }: { authenticated: boolean }) {
  const { t } = useTranslation()

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-header/90 backdrop-blur-sm">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-6">
          <Link href="/" className="flex items-center gap-2.5 text-sm font-semibold tracking-tight">
            <Image
              src="/brand/lumiere-logo-light.svg"
              alt={t("workspaceShell.landing.brand")}
              width={28}
              height={28}
              className="dark:hidden"
              priority
            />
            <Image
              src="/brand/lumiere-logo-dark.svg"
              alt={t("workspaceShell.landing.brand")}
              width={28}
              height={28}
              className="hidden dark:block"
              priority
            />
            <span>{t("workspaceShell.landing.brand")}</span>
          </Link>

          <nav className="flex items-center gap-2">
            {authenticated ? (
              <Link href="/overview" className={buttonVariants({ size: "sm" })}>
                {t("common.openWorkspace")}
                <ArrowRight className="ml-1.5 size-3.5" />
              </Link>
            ) : (
              <>
                <Link href="/sign-in" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                  {t("auth.signIn.submit")}
                </Link>
                <Link href="/sign-up" className={buttonVariants({ size: "sm" })}>
                  {t("auth.signUp.submit")}
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto flex w-full max-w-6xl flex-col items-center px-6 pb-16 pt-20 text-center sm:pt-28">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1 text-xs font-medium text-muted-foreground shadow-2xs">
            <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
            {t("workspaceShell.landing.eyebrow")}
          </div>

          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-foreground sm:text-5xl lg:text-6xl">
            {t("workspaceShell.landing.headline")}
          </h1>

          <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            {t("workspaceShell.landing.subtitle")}
          </p>

          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <LandingActions authenticated={authenticated} />
          </div>

          <div className="mt-16 grid w-full gap-4 text-left sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITY_KEYS.map(({ icon: Icon, titleKey, descriptionKey }) => (
              <div
                key={titleKey}
                className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding) shadow-2xs transition-colors hover:border-primary/35"
              >
                <div className="mb-3 inline-flex size-9 items-center justify-center rounded-md bg-accent text-accent-foreground">
                  <Icon className="size-4" aria-hidden="true" />
                </div>
                <h2 className="text-sm font-semibold text-card-foreground">{t(titleKey)}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {t(descriptionKey)}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-border bg-card/50">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-primary" aria-hidden="true" />
            {t("workspaceShell.landing.footerLeft")}
          </span>
          <span>{t("workspaceShell.landing.footerRight")}</span>
        </div>
      </footer>
    </div>
  )
}
