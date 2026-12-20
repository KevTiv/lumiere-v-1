import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
export const LOCALES_DIR = join(__dirname, "../packages/i18n/src/locales")
export const EN_LOCALE_DIR = join(LOCALES_DIR, "en")

/** @returns {string[]} */
export function listEnLocaleFiles() {
  return readdirSync(EN_LOCALE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => join(EN_LOCALE_DIR, name))
}

/** @returns {Record<string, unknown>} */
export function loadEnLocale() {
  /** @type {Record<string, unknown>} */
  const merged = {}
  /** @type {Map<string, string>} */
  const seen = new Map()
  for (const file of listEnLocaleFiles()) {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Locale namespace file must be a JSON object: ${file}`)
    }
    for (const [key, value] of Object.entries(parsed)) {
      const existing = seen.get(key)
      if (existing) {
        throw new Error(`Duplicate top-level key "${key}" across ${existing} and ${file}`)
      }
      seen.set(key, file)
      merged[key] = value
    }
  }
  return merged
}
