// @vitest-environment node
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const base = readFileSync(new URL("../styles/tokens-base.css", import.meta.url), "utf8")
const extended = readFileSync(new URL("../styles/theme-extended.css", import.meta.url), "utf8")
const colorVision = readFileSync(new URL("../styles/color-vision.css", import.meta.url), "utf8")
const palettes = {
  default: "",
  ocean: readFileSync(new URL("../styles/palettes/ocean.css", import.meta.url), "utf8"),
  clay: readFileSync(new URL("../styles/palettes/clay.css", import.meta.url), "utf8"),
  plum: readFileSync(new URL("../styles/palettes/plum.css", import.meta.url), "utf8"),
}

function declarations(css: string, selector: string) {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing theme selector: ${selector}`)
  const block = css.slice(start, css.indexOf("}", start))
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]))
}

function rgb(channels: string): number[] {
  const match = channels.match(/^([\d.]+) ([\d.]+)% ([\d.]+)%$/)
  if (!match) throw new Error(`Not an HSL colour: ${channels}`)
  const hue = Number(match[1]) / 30
  const saturation = Number(match[2]) / 100
  const lightness = Number(match[3]) / 100
  const amplitude = saturation * Math.min(lightness, 1 - lightness)
  return [0, 8, 4].map((offset) => {
    const k = (offset + hue) % 12
    return lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  })
}

function luminance(colour: number[]) {
  const [r, g, b] = colour.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(a: number[], b: number[]) {
  const values = [luminance(a), luminance(b)].sort((left, right) => right - left)
  return (values[0]! + 0.05) / (values[1]! + 0.05)
}

describe("shared theme roles", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const [palette, css] of Object.entries(palettes)) {
      it.each([false, true])(`${mode}/${palette} keeps roles legible with color vision support = %s`, (enabled) => {
        const selector = mode === "dark" ? ".dark" : ":root"
        const tokens = { ...declarations(base, ":root"), ...declarations(extended, ":root"),
          ...(mode === "dark" ? { ...declarations(base, selector), ...declarations(extended, selector) } : {}),
          ...(css ? declarations(css, `${mode === "dark" ? ".dark" : ":root.light"}[data-palette="${palette}"]`) : {}),
          ...(enabled ? declarations(colorVision, `:root.${mode}[data-color-vision]`) : {}),
        }
        function colour(token: string): number[] {
          const value = tokens[token]!
          const alias = value.match(/^var\(--([\w-]+)\)$/)
          return alias ? colour(alias[1]!) : rgb(value)
        }

        const tint = (token: string, alpha: number) =>
          colour(token).map((channel, index) => channel * alpha + colour("card")[index]! * (1 - alpha))

        for (const [foreground, background] of [
          ["header-foreground", "header"], ["sidebar-title", "sidebar-title-bg"],
          ["primary", "card"], ["primary", "background"],
          ["popover-foreground", "popover"], ["muted-foreground", "background"],
          ["foreground", "background"], ["card-foreground", "card"],
          ["muted-foreground", "muted"], ["muted-foreground", "card"],
          ["primary-foreground", "primary"], ["secondary-foreground", "secondary"],
          ["accent-foreground", "accent"], ["sidebar-foreground", "sidebar"],
          ["sidebar-muted-foreground", "sidebar"], ["header-muted-foreground", "header"],
          ["sidebar-accent-foreground", "sidebar-accent"], ["sidebar-primary-foreground", "sidebar-primary"],
        ]) expect(contrast(colour(foreground!), colour(background!)), `${foreground}/${background}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(colour("sidebar-ring"), colour("sidebar")), "sidebar focus").toBeGreaterThanOrEqual(3)
        for (const index of [1, 2, 3, 4, 5]) {
          expect(contrast(colour(`chart-${index}`), colour("card")), `chart ${index}`).toBeGreaterThanOrEqual(3)
        }
        for (const role of ["ring", "input"]) {
          for (const surface of ["background", "card"]) {
            expect(contrast(colour(role), colour(surface)), `${role}/${surface}`).toBeGreaterThanOrEqual(3)
          }
        }
        for (const role of ["success", "warning", "info", "destructive"]) {
          expect(contrast(colour(role), colour("card")), `${role} text`).toBeGreaterThanOrEqual(4.5)
          expect(contrast(colour(`${role}-foreground`), colour(role)), `${role} solid`).toBeGreaterThanOrEqual(4.5)
          expect(contrast(colour(role), tint(role, 0.2)), `${role} soft badge`).toBeGreaterThanOrEqual(4.5)
        }
        // Color vision support swaps the category hues for the chart ones, which are tuned as fills.
        if (!enabled) {
          for (const role of ["category-1", "category-2", "category-3", "category-4", "category-5", "category-6"]) {
            expect(contrast(colour(role), colour("card")), `${role} text`).toBeGreaterThanOrEqual(4.5)
            expect(contrast(colour(role), tint(role, 0.1)), `${role} badge`).toBeGreaterThanOrEqual(4.5)
          }
        }
      })
    }
  }

  it("uses the loaded Geist font variables with system fallbacks, not a separate font", () => {
    expect(base).toContain('var(--font-geist-sans, "Geist", ui-sans-serif, system-ui, sans-serif)')
    expect(base).toContain('var(--font-geist-mono, "Geist Mono", ui-monospace, monospace)')
  })
})
