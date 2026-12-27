import type { Metadata } from "next"
import Link from "next/link"
import { buttonVariants } from "@lumiere/ui/components/button"

export const metadata: Metadata = {
  title: "Page not found",
}

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-16 text-foreground">
      <section
        aria-labelledby="not-found-title"
        className="w-full max-w-md space-y-5 rounded-xl border bg-card p-8 text-center shadow-xs"
      >
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">404</p>
        <div className="space-y-2">
          <h1 id="not-found-title" className="text-2xl font-semibold tracking-tight">
            Page not found
          </h1>
          <p className="text-sm text-muted-foreground">
            The page you are looking for does not exist or may have been moved.
          </p>
        </div>
        <div className="flex justify-center pt-1">
          <Link href="/overview" className={buttonVariants({ variant: "default" })}>
            Back to Overview
          </Link>
        </div>
      </section>
    </main>
  )
}
