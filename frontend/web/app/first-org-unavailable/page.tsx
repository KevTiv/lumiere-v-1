import Link from "next/link"
import { Lock } from "lucide-react"

export default function FirstOrgUnavailablePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl items-center justify-center px-6 py-16">
      <section className="w-full space-y-4 rounded-(--panel-radius) border border-border bg-card p-8 text-card-foreground shadow-sm">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <Lock className="size-3.5 text-primary" aria-hidden="true" />
          Lumière Workspace
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold tracking-tight">
            This workspace isn&apos;t available yet
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            This area isn&apos;t enabled for your organization yet. You can return
            to your active Finance workspaces to continue working.
          </p>
        </div>
        <div className="pt-1">
          <Link
            href="/accounting"
            className="inline-flex h-8 items-center justify-center rounded-(--control-radius) bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            Return to Finance
          </Link>
        </div>
      </section>
    </main>
  )
}
