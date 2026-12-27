"use client"

import Link from "next/link"
import { Button, buttonVariants } from "@lumiere/ui/components/button"

export default function RootError({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-16 text-foreground">
      <section
        role="alert"
        aria-labelledby="root-error-title"
        className="w-full max-w-md space-y-5 rounded-xl border bg-card p-8 text-center shadow-xs"
      >
        <div className="space-y-2">
          <h1 id="root-error-title" className="text-2xl font-semibold tracking-tight">
            Something went wrong
          </h1>
          <p className="text-sm text-muted-foreground">
            We couldn&apos;t load this page. Try again, or return to Overview to continue your work.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <Button type="button" onClick={() => reset()}>
            Try again
          </Button>
          <Link href="/overview" className={buttonVariants({ variant: "outline" })}>
            Back to Overview
          </Link>
        </div>
      </section>
    </main>
  )
}
