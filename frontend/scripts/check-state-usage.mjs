import { readFileSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { namespaces } from "./generate-state-labels.mjs"
import { loadEnLocale } from "./load-en-locale.mjs"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const migratedOptions = Object.values(namespaces).map(
  ({ namespace, property = "state" }) => `${namespace}.filters.${property}.options`,
)
export const labelHelperName = (name) => name.replace(/(State|Status|Outcome)$/, "") + "Labels"
const labelHelpers = new Set(Object.keys(namespaces).map(labelHelperName))
const isMigratedOption = (key) =>
  migratedOptions.some((prefix) => key === prefix || key.startsWith(prefix + "."))

/** Count source keys before fallbacks. Only migrated domains have a zero-duplicate policy. */
export function auditCatalog(catalog) {
  const labels = new Map()
  function collect(value, key) {
    if (typeof value === "string") labels.set(key, value)
    else if (value && typeof value === "object") {
      for (const [part, child] of Object.entries(value)) collect(child, key ? `${key}.${part}` : part)
    }
  }
  collect(catalog, "")
  const groups = new Set()
  const obsolete = []
  let paired = 0
  let identical = 0
  for (const [key, label] of labels) {
    if (isMigratedOption(key)) obsolete.push(key)
    const match = /^(.+)\.states\.([^.]+)$/.exec(key)
    if (!match) continue
    const option = labels.get(`${match[1]}.filters.state.options.${match[2]}`)
    if (option === undefined) continue
    groups.add(match[1])
    paired++
    if (option === label) identical++
  }
  return { groups: groups.size, paired, identical, obsolete }
}

const comparison = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
])
const stateKey =
  /(?:^|\.)(?:states?|status(?:es)?|steps?|stages?|phases?|\w+(?:States?|Status(?:es)?|Steps?|Stages?|Phases?))(?=\.|[A-Z]|$)/
const normalizers = new Set(["trim", "toLowerCase", "toUpperCase", "toLocaleLowerCase", "toLocaleUpperCase"])

function keyPattern(node) {
  if (!node) return ""
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((part) => "*" + part.literal.text).join("")
  }
  return ""
}

// Follow direct comparisons through casts and casing only. Rendering a label inside an
// already-gated branch is valid, as are text search, interpolation and fallback checks.
function isDecision(node, key) {
  const parent = node.parent
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent)) {
    return isDecision(parent, key)
  }
  if (
    ts.isPropertyAccessExpression(parent) &&
    normalizers.has(parent.name.text) &&
    ts.isCallExpression(parent.parent)
  ) {
    return isDecision(parent.parent, key)
  }
  if (ts.isBinaryExpression(parent) && comparison.has(parent.operatorToken.kind)) {
    const other = parent.left === node ? parent.right : parent.left
    if (ts.isStringLiteralLike(other) && (other.text === key || !other.text)) return false
    return other.kind !== ts.SyntaxKind.NullKeyword && !(ts.isIdentifier(other) && other.text === "undefined")
  }
  if (ts.isSwitchStatement(parent) || ts.isCaseClause(parent)) return true
  if (ts.isArrayLiteralExpression(parent)) {
    const access = parent.parent
    return (
      ts.isPropertyAccessExpression(access) &&
      access.name.text === "includes" &&
      ts.isCallExpression(access.parent)
    )
  }
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    const { expression, name } = parent.expression
    return name.text === "includes" && ts.isArrayLiteralExpression(expression)
  }
  return false
}

/** Catch reverse lookups at the expression itself, without inspecting comments or prose. */
export function checkSource(text, file) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const violations = []
  function flag(node, message) {
    const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
    violations.push(`${file}:${line}: ${message}`)
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
      if (ts.isIdentifier(name) && name.text === "t") {
        const key = keyPattern(node.arguments[0])
        if (isMigratedOption(key)) flag(node, `Retired filter key ${key}. Reuse the domain label options.`)
        if (stateKey.test(key) && isDecision(node, key)) flag(node, `Compare the ID instead of t("${key}").`)
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "label" &&
        ts.isIdentifier(callee.expression) &&
        labelHelpers.has(callee.expression.text) &&
        isDecision(node, "")
      ) {
        flag(node, "Carry the canonical ID through callbacks instead of comparing translated labels.")
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return violations
}

const excluded = new Set(["dev", "generated", "fixtures", "__fixtures__", "__tests__", "tests", "mocks"])
function scan(directory, violations) {
  for (const entry of readdirSync(resolve(frontend, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`
    if (entry.isDirectory()) {
      if (!excluded.has(entry.name)) scan(path, violations)
    } else if (/\.tsx?$/.test(path) && !/\.(?:spec|test|stories|d)\.tsx?$/.test(path)) {
      const text = readFileSync(resolve(frontend, path), "utf8")
      if (/\bt\b|Labels/.test(text)) violations.push(...checkSource(text, path))
    }
  }
}

function main(args) {
  const violations = []
  let total = 0
  const locales = "packages/i18n/src/locales"
  const localeCatalogs = [
    { locale: "en", path: `${locales}/en`, catalog: loadEnLocale() },
    ...readdirSync(resolve(frontend, locales))
      .sort()
      .filter((file) => file.endsWith(".json"))
      .map((file) => ({
        locale: file.slice(0, -5),
        path: `${locales}/${file}`,
        catalog: JSON.parse(readFileSync(resolve(frontend, `${locales}/${file}`), "utf8")),
      })),
  ]
  for (const { locale, path, catalog } of localeCatalogs) {
    const { groups, paired, identical, obsolete } = auditCatalog(catalog)
    if (locale !== "rw-x-en") total += identical
    console.log(
      `${locale}: ${identical}/${paired} identical state/filter pairs across ${groups} entity groups`,
    )
    for (const key of obsolete) violations.push(`${path}: Remove the retired filter option ${key}.`)
  }
  console.log(`${total} identical pairs across maintained source packs (generated overrides excluded).`)
  for (const root of [
    "web/app",
    "web/lib",
    "web/hooks",
    "web/components",
    "packages/ui/src",
    "packages/erp-shared/src",
    "packages/erp-workflows/src",
    "packages/query-hooks/src",
  ]) {
    scan(root, violations)
  }
  if (violations.length) {
    console.error(violations.join("\n"))
    if (!args.includes("--report-only")) process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}
