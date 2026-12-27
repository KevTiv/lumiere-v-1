import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const localeDir = "packages/i18n/src/locales/en"
const uiRoots = ["web/app/(auth)"]
const excludedDirectories = new Set(["(dev)", "dev", "tests", "__tests__", "fixtures", "__fixtures__", "node_modules"])

const BANNED_PATTERNS = [
  {
    id: "spacetimedb",
    regex: /\bSpacetimeDB\b/i,
    hint: 'replace "SpacetimeDB" with plain business wording (e.g. "the workspace" or "the service")',
  },
  {
    id: "workos",
    regex: /\b(?:WorkOS|AuthKit)\b/i,
    hint: 'replace "WorkOS" / "AuthKit" with "single sign-on" or "your sign-in provider"',
  },
  {
    id: "idempotency-key",
    regex: /\bidempotency\s+keys?\b/i,
    hint: 'replace "idempotency key" with "request reference" or "duplicate-protection key"',
  },
  {
    id: "loaded-records",
    regex: /\bloaded\s+records?\b/i,
    hint: 'replace "loaded records" with "visible records" or "records"',
  },
  {
    id: "reducer",
    regex: /\breducers?\b/i,
    hint: 'replace "reducer" with plain business wording (e.g. "action" or "rule")',
  },
  {
    id: "raw-currency-id",
    regex: /\b[A-Z]{3}\s*\(#\d+\)/,
    hint: 'format currencies as plain codes (e.g. "EUR" or "EUR — Euro"), never "EUR (#1)"',
  },
]

const USER_VISIBLE_JSX_ATTRS = new Set([
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "title",
  "placeholder",
  "alt",
  "label",
])

function excluded(file) {
  return file.split("/").some((part) => excludedDirectories.has(part)) ||
    /\.(test|spec)\.tsx?$/.test(file)
}

/** Strip {{interpolation}} placeholder tokens so variable names like {{reducer}} are not flagged. */
function stripInterpolations(text) {
  return text.replace(/\{\{[^}]+\}\}/g, "")
}

function matchBanned(text) {
  const cleaned = stripInterpolations(text)
  const hits = []
  for (const rule of BANNED_PATTERNS) {
    const match = rule.regex.exec(cleaned)
    if (match) {
      hits.push({ rule, matched: match[0] })
    }
  }
  return hits
}

function localeViolations(jsonSource, file) {
  const parsed = JSON.parse(jsonSource)
  const found = []

  function walk(node, keyPath) {
    if (typeof node === "string") {
      for (const { rule, matched } of matchBanned(node)) {
        found.push(`${file} :: ${keyPath}: banned engineering term "${matched}" (${rule.id}) — ${rule.hint}`)
      }
      return
    }
    if (node && typeof node === "object" && !Array.isArray(node)) {
      for (const [key, value] of Object.entries(node)) {
        walk(value, keyPath ? `${keyPath}.${key}` : key)
      }
    }
  }

  walk(parsed, "")
  return found
}

function isInsideNonCustomerContext(node, ast) {
  let current = node.parent
  let child = node
  while (current) {
    if (
      ts.isImportDeclaration(current) ||
      ts.isExportDeclaration(current) ||
      ts.isExternalModuleReference(current) ||
      ts.isTypeNode(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isInterfaceDeclaration(current)
    ) {
      return true
    }
    if (ts.isPropertyAssignment(current) && current.name === child) {
      return true
    }
    if (ts.isJsxAttribute(current)) {
      const attrName = current.name.getText(ast)
      return !USER_VISIBLE_JSX_ATTRS.has(attrName)
    }
    if (ts.isCallExpression(current) && current.arguments[0] === child) {
      const callee = current.expression.getText(ast)
      // Skip i18n lookup keys like t("auth.acceptInvite.continueWithWorkOs"), API paths, router calls, etc.
      if (
        callee === "t" ||
        callee.endsWith(".t") ||
        callee === "apiFetch" ||
        callee === "fetch" ||
        callee === "import" ||
        callee === "require" ||
        /\.get$/.test(callee) ||
        /router\.(push|replace)$/.test(callee)
      ) {
        return true
      }
    }
    child = current
    current = current.parent
  }
  return false
}

function looksLikePathOrIdentifier(text) {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed)) return true
  // Bare dotted i18n key or camelCase/snake_case identifier without spaces
  if (!/\s/.test(trimmed) && /^[a-z][a-zA-Z0-9_.-]*$/.test(trimmed)) return true
  return false
}

function tsxViolations(source, file) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const found = []
  const report = (node, text) => {
    for (const { rule, matched } of matchBanned(text)) {
      const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
      found.push(`${file}:${line + 1}: banned engineering term "${matched}" (${rule.id}) — ${rule.hint}`)
    }
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      const text = node.text.trim()
      if (text) report(node, text)
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isInsideNonCustomerContext(node, ast) && !looksLikePathOrIdentifier(node.text)) {
        report(node, node.text)
      }
    } else if (ts.isTemplateExpression(node)) {
      if (!isInsideNonCustomerContext(node, ast)) {
        if (node.head.text.trim()) report(node.head, node.head.text)
        for (const span of node.templateSpans) {
          if (span.literal.text.trim()) report(span.literal, span.literal.text)
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(ast)
  return found
}

async function scanLocales(directory) {
  const found = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue
    const file = `${directory}/${entry.name}`
    const content = await readFile(path.join(frontend, file), "utf8")
    found.push(...localeViolations(content, file))
  }
  return found
}

async function scanUi(directory) {
  const found = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`
    if (excluded(file)) continue
    if (entry.isDirectory()) found.push(...(await scanUi(file)))
    else if (/\.tsx?$/.test(file)) {
      found.push(...tsxViolations(await readFile(path.join(frontend, file), "utf8"), file))
    }
  }
  return found
}

if (process.argv.includes("--self-test")) {
  const loc = "packages/i18n/src/locales/en/example.json"
  const ui = "web/app/(auth)/accept-invite/example.tsx"

  const localeCases = [
    // Violations
    [JSON.stringify({ msg: "Failed to connect to SpacetimeDB" }), 1],
    [JSON.stringify({ msg: "Link your WorkOS account" }), 1],
    [JSON.stringify({ msg: "WorkOS AuthKit status" }), 1],
    [JSON.stringify({ msg: "Idempotency key" }), 1],
    [JSON.stringify({ msg: "Showing 10 of 20 loaded records" }), 1],
    [JSON.stringify({ msg: "Rule passed to match reducers." }), 1],
    [JSON.stringify({ msg: "Default currency: EUR (#1)" }), 1],
    // Allowed
    [JSON.stringify({ continueWithWorkOs: "Continue with email" }), 0],
    [JSON.stringify({ idempotencyKey: "Request reference" }), 0],
    [JSON.stringify({ allowlistDeleteAria: "Remove {{reducer}} from allowlist" }), 0],
    [JSON.stringify({ count: "{{shown}} of {{total}} visible records" }), 0],
    [JSON.stringify({ currency: "EUR — Euro" }), 0],
    [JSON.stringify({ msg: "Failed to connect to the workspace" }), 0],
  ]

  for (const [json, expected] of localeCases) {
    const actual = localeViolations(json, loc)
    assert.equal(actual.length, expected, `Locale expected ${expected}, got ${actual.length}: ${actual.join("; ")}\n${json}`)
  }

  const tsxCases = [
    // Violations
    [`export function Page() { return <p>Only your WorkOS identity can accept.</p> }`, 1],
    [`export function Page() { const msg = "Failed to connect to SpacetimeDB"; return <p>{msg}</p> }`, 1],
    [`export function Page() { return <button aria-label="Show loaded records">Show</button> }`, 1],
    [`export function Page() { return <span>EUR (#1)</span> }`, 1],
    [`export function Page() { const e = "Missing idempotency key for retry"; return <p>{e}</p> }`, 1],
    // Allowed
    [
      `import { redirectToWorkOsForInvite } from "@/app/actions/workos-auth"
       // WorkOS comment should not trigger
       export function Page({ t }: { t: (k: string) => string }) {
         const res = apiFetch("/api/auth/workos-callback")
         return <button data-testid="workos-btn" onClick={() => redirectToWorkOsForInvite()}>{t("auth.acceptInvite.continueWithWorkOs")}</button>
       }`,
      0,
    ],
    [`export function Page() { return <p>Only your administrator-approved sign-in account can accept.</p> }`, 0],
  ]

  for (const [source, expected] of tsxCases) {
    const actual = tsxViolations(source, ui)
    assert.equal(actual.length, expected, `TSX expected ${expected}, got ${actual.length}: ${actual.join("; ")}\n${source}`)
  }

  assert.equal(excluded("web/app/(auth)/accept-invite/hosted-accept-invite.test.tsx"), true)
  assert.equal(excluded("web/app/(auth)/accept-invite/hosted-accept-invite.tsx"), false)
  console.log("Customer vocabulary guard: 22 self-tests passed")
} else {
  const found = [
    ...(await scanLocales(localeDir)),
    ...(await Promise.all(uiRoots.map(scanUi))).flat(),
  ]
  if (found.length) {
    console.error(found.sort().join("\n"))
    process.exitCode = 1
  } else {
    console.log("Customer vocabulary guard passed (en locales and auth/invite UI)")
  }
}
