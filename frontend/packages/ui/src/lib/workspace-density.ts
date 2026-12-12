export type Density = "comfortable" | "compact"

export const DENSITY_STORAGE_KEY = "lumiere-density"
export const COMPACT_DESKTOP_QUERY = "(min-width: 768px) and (pointer: fine)"

export function parseDensity(value: string | null): Density | undefined {
  return value === "compact" || value === "comfortable" ? value : undefined
}

// Runs in <head> before the React tree hydrates. Blocked storage still gets the device default.
export const densityInitScript = `(function(){
  var root=document.documentElement, preference;
  try { preference=window.localStorage.getItem("${DENSITY_STORAGE_KEY}"); } catch (_) {}
  var auto=preference!=="compact" && preference!=="comfortable";
  root.toggleAttribute("data-density-auto", auto);
  root.dataset.density=auto
    ? (window.matchMedia && window.matchMedia("${COMPACT_DESKTOP_QUERY}").matches ? "compact" : "comfortable")
    : preference;
})();`
