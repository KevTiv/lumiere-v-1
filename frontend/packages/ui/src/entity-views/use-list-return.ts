"use client"

import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { EntityRow } from "../lib/entity-view-types"
import { consumeListAnchor, returnRowIndex, type readListAnchor } from "../lib/record-list-context"
import type { ListLocation } from "../lib/workspace-position"

export function listScroller(table: HTMLElement | null) {
  return table?.closest<HTMLElement>('[data-slot="sidebar-inset"]') ?? document.scrollingElement
}

/** Resolve IDs against the settled, visible data. Never replay a selection or an action. */
export function useListReturn({
  anchor, location, ready, rows, rowKey, pageSize, page, setPage, viewport,
}: {
  anchor: ReturnType<typeof readListAnchor>
  location?: ListLocation
  ready: boolean
  rows: readonly EntityRow[]
  rowKey: string
  pageSize: number
  page: number
  setPage: (page: number) => void
  viewport: RefObject<HTMLDivElement | null>
}) {
  const restored = useRef(false)
  const [missing, setMissing] = useState(false)
  useLayoutEffect(() => {
    if (!ready || !anchor || restored.current || anchor.owner !== location?.owner || anchor.route !== location.route) return
    const ids = rows.map(row => String(row[rowKey] ?? ""))
    const index = returnRowIndex(anchor.ids, anchor.rowId, ids)
    const targetPage = Math.floor(index / pageSize) + 1
    if (index >= 0 && targetPage !== page) {
      setPage(targetPage)
      return
    }
    const frame = requestAnimationFrame(() => {
      const table = viewport.current
      if (!table) return
      restored.current = true
      consumeListAnchor()
      const id = ids[index]
      if (id !== anchor.rowId) setMissing(true)
      const row = Array.from(table.querySelectorAll<HTMLElement>("[data-record-return-id]"))
        .find(node => node.dataset.recordReturnId === id)
      if (!row) return
      const scroller = listScroller(table)
      if (scroller) scroller.scrollTop = anchor.scrollTop
      table.scrollLeft = anchor.scrollLeft
      table.scrollTop = anchor.tableScrollTop
      const target = anchor.focus === "row" && row.tabIndex === 0 ? row : row.querySelector<HTMLElement>("a[href]") ?? row
      target.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" })
      const header = table.querySelector("thead")
      if (header && table.scrollHeight > table.clientHeight) {
        const offset = target.getBoundingClientRect().top - header.getBoundingClientRect().bottom
        if (offset < 0) table.scrollTop += offset
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [anchor, location, ready, rows, rowKey, pageSize, page, setPage, viewport])
  return missing && location?.route === anchor?.route
}
