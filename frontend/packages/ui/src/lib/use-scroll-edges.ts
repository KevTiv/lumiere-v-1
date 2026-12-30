import { useCallback } from "react"

/**
 * For a one-line tab strip that scrolls sideways: marks the edges with hidden tabs, so CSS can fade
 * them, and keeps the current tab in view. Scrolls only the strip, never the page.
 */
export function useScrollEdges<T extends HTMLElement>() {
  return useCallback((strip: T | null) => {
    if (!strip) return
    const markEdges = () => {
      const position = Math.abs(strip.scrollLeft)
      strip.toggleAttribute("data-more-start", position > 1)
      strip.toggleAttribute("data-more-end", strip.scrollWidth - strip.clientWidth - position > 1)
    }
    const showCurrent = () => {
      const current = strip.querySelector<HTMLElement>("[aria-current=page], [aria-selected=true]")
      if (current && strip.scrollWidth > strip.clientWidth) {
        const tab = current.getBoundingClientRect()
        const box = strip.getBoundingClientRect()
        if (tab.left < box.left || tab.right > box.right) strip.scrollLeft += tab.left + tab.width / 2 - box.left - box.width / 2
      }
      markEdges()
    }
    showCurrent()
    const changes = new MutationObserver(showCurrent)
    changes.observe(strip, { attributeFilter: ["aria-current", "aria-selected"], childList: true, subtree: true })
    const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(showCurrent)
    size?.observe(strip)
    strip.addEventListener("scroll", markEdges, { passive: true })
    return () => {
      changes.disconnect()
      size?.disconnect()
      strip.removeEventListener("scroll", markEdges)
    }
  }, [])
}
