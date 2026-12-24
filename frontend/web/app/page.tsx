import Image from "next/image"
import Link from "next/link"
import { ArrowRight, BarChart3, Boxes, CheckCircle2, Layers, ShieldCheck } from "lucide-react"
import { getBrowserStdbSession, hasAuthenticatedIdentity } from "@/lib/browser-session"
import { LandingActions } from "./landing-actions"

const PRIMARY_LINK_CLASS =
  "inline-flex h-8 items-center justify-center rounded-(--control-radius) bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
const GHOST_LINK_CLASS =
  "inline-flex h-8 items-center justify-center rounded-(--control-radius) px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"

const CAPABILITIES = [
  {
    icon: BarChart3,
    title: "Finance & Accounting",
    description:
      "Multi-currency ledgers, invoicing, bank reconciliation, budgets, and live financial reporting.",
  },
  {
    icon: Boxes,
    title: "Sales, Purchasing & Inventory",
    description:
      "End-to-end order fulfillment, warehouse stock tracking, lot traceability, and vendor procurement.",
  },
  {
    icon: Layers,
    title: "Projects, HR & Operations",
    description:
      "Resource allocation, timesheets, manufacturing workorders, fleet, and unified daily work boards.",
  },
  {
    icon: ShieldCheck,
    title: "Governed AI & Approvals",
    description:
      "Human-in-the-loop approval workflows, auditable AI action drafts, and company-scoped access control.",
  },
] as const

export default async function LandingPage() {
  const session = await getBrowserStdbSession()
  const authenticated = hasAuthenticatedIdentity(session)

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border bg-header/90 backdrop-blur-sm">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-6">
          <Link href="/" className="flex items-center gap-2.5 text-sm font-semibold tracking-tight">
            <Image
              src="/brand/lumiere-logo-light.svg"
              alt="Lumière"
              width={28}
              height={28}
              className="dark:hidden"
              priority
            />
            <Image
              src="/brand/lumiere-logo-dark.svg"
              alt="Lumière"
              width={28}
              height={28}
              className="hidden dark:block"
              priority
            />
            <span>Lumière ERP</span>
          </Link>

          <nav className="flex items-center gap-2">
            {authenticated ? (
              <Link href="/overview" className={PRIMARY_LINK_CLASS}>
                Open workspace
                <ArrowRight className="ml-1.5 size-3.5" />
              </Link>
            ) : (
              <>
                <Link href="/sign-in" className={GHOST_LINK_CLASS}>
                  Sign in
                </Link>
                <Link href="/sign-up" className={PRIMARY_LINK_CLASS}>
                  Create account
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
            Real-time modular ERP workspace
          </div>

          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-foreground sm:text-5xl lg:text-6xl">
            Run your operations from one modular workspace.
          </h1>

          <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            Connect finance, sales, inventory, manufacturing, projects, and approvals on a single
            real-time foundation built for quiet operational clarity.
          </p>

          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <LandingActions authenticated={authenticated} />
          </div>

          <div className="mt-16 grid w-full gap-4 text-left sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITIES.map(({ icon: Icon, title, description }) => (
              <div
                key={title}
                className="rounded-(--panel-radius) border border-border bg-card p-5 shadow-2xs transition-colors hover:border-primary/35"
              >
                <div className="mb-3 inline-flex size-9 items-center justify-center rounded-md bg-accent text-accent-foreground">
                  <Icon className="size-4" aria-hidden="true" />
                </div>
                <h2 className="text-sm font-semibold text-card-foreground">{title}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  {description}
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
            Lumière ERP · Multi-company operational workspace
          </span>
          <span>Real-time ledger, inventory, and workflow execution</span>
        </div>
      </footer>
    </div>
  )
}
