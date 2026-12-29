"use client"

import { lazy, Suspense, useState } from "react"
import type { ChatImportTask } from "./chat-import-task"
import type { ImportCapability } from "./import-workflow"
import type { SavedImportScope } from "./use-saved-import-task"

const Picker = lazy(() => import("./import-destination-picker"))

export type DestinationGuideProps =
  | { kind: "guided"; target: string; onChoose: (key: string) => void }
  | {
      kind: "saved"
      scope: SavedImportScope
      review: ChatImportTask["reviews"][number]
      capabilities?: readonly ImportCapability[]
      onPreview: () => void
    }

export function ImportDestinationGuide(props: DestinationGuideProps) {
  const [open, setOpen] = useState(false)
  return (
    <details
      className="rounded-(--panel-radius) border p-(--panel-padding) text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Find an import destination or resolve a missing import
      </summary>
      {open && (
        <Suspense fallback={<p role="status">Loading destinations…</p>}>
          <Picker {...props} />
        </Suspense>
      )}
    </details>
  )
}
