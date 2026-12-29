import assert from "node:assert/strict"
import { readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const roots = ["packages/ui/src", "web/app", "web/components", "web/lib"]
const baselinePath = path.join(frontend, "scripts/ui-principles-baseline.json")

// Existing uses are counted in the baseline. The count may only fall.
const BOX_RE = /(?<![\w:-])(?:border|bg-[a-z][\w/-]*)(?![\w/-])/
const COUNTED_RULES = {
  "panel-padding": {
    find: (text) => BOX_RE.test(text) ? text.match(/(?<![\w:-])p-[345](?![\w.-])/g) : null,
    hint: "use p-(--panel-padding), or py-(--item-padding) on rows and notices",
  },
  corner: {
    find: (text) => text.match(/(?<![\w-])rounded(?:-(?:md|lg|xl|2xl|3xl))?!?(?=\s|$)/g),
    hint: "use rounded-(--control-radius) on controls and rounded-(--panel-radius) on panels",
    except: new Set([
      "packages/ui/src/components/sidebar.tsx",
      "packages/ui/src/ai-chat/panel/chat-composer.tsx",
      "packages/ui/src/ai-chat/panel/chat-message-item.tsx",
    ]),
  },
  "faded-border": {
    find: (text) => text.match(/(?<![\w-])(?:border|divide)-(?:border|divider)\/\d+/g),
    hint: "use border-border to enclose and border-divider to separate",
  },
  "faint-focus": {
    find: (text) => text.match(/(?<![\w-])(?:focus|focus-visible|focus-within):(?:(?:ring|outline)-[a-z][a-z-]*\/\d+|ring-1)(?![\w.])/g),
    hint: "use the solid 2px ring",
  },
  "text-size": {
    find: (text) => text.match(/(?<![\w-])text-(?:\[[\d.]+(?:px|rem)\]|lg|[3-9]xl)(?=[\s/!]|$)/g),
    hint: "use text-xs, text-sm, text-base, text-xl or text-2xl",
  },
}

export function countedFindings(source, file) {
  const findings = []
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) return
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const [rule, { find, hint, except }] of Object.entries(COUNTED_RULES)) {
        if (except?.has(file)) continue
        for (const match of find(node.text) ?? []) findings.push({ rule, text: `${file}:${lineOf(ast, node)}: [${rule}] ${match}: ${hint}` })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return findings
}

export function compareCounts(current, baseline) {
  return Object.keys(COUNTED_RULES).flatMap((rule) => {
    const count = current[rule] ?? 0
    const allowed = baseline[rule] ?? 0
    if (count > allowed) return [`[${rule}] ${count} uses, ${allowed} allowed: ${COUNTED_RULES[rule].hint} (list them with pnpm ui-principles:report)`]
    if (count < allowed) return [`[${rule}] down from ${allowed} to ${count}: run pnpm ui-principles:lower to keep it there`]
    return []
  })
}

const BORDER_LEFT_ACCENT_RE =
  /\bborder-l-(?:2|4|8|primary|destructive|warning|success|info|amber|emerald|red|blue|indigo|violet|purple|sky|teal|orange|rose|green|yellow)\b/
const NEUTRAL_BLOCKQUOTE_RE = /\[&_blockquote\]:border-l-2\s+\[&_blockquote\]:border-border\b/
const GRADIENT_CLASS_RE = /\bbg-(?:gradient|linear)-/
const ACTIVE_FONT_WEIGHT_RE =
  /\b(?:data-\[state=active\]|data-active|aria-selected|aria-current|aria-pressed):font-(?:semibold|bold)\b/
const CURVED_CHART_TYPES = new Set(["monotone", "natural", "basis", "monotoneX", "monotoneY"])
const MENU_ITEM_TAGS = new Set(["SelectItem", "DropdownMenuItem", "CommandItem", "ContextMenuItem"])
const MODAL_ROOT_TAGS = new Set(["Dialog", "AlertDialog", "Sheet"])

function lineOf(ast, node) {
  return ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
}

function stringLiteralText(node) {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isJsxExpression(node) && node.expression) {
    if (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression)) {
      return node.expression.text
    }
  }
  return null
}

function collectClassStrings(node, out) {
  if (!node) return
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    out.push({ text: node.text, node })
    return
  }
  if (ts.isTemplateExpression(node)) {
    out.push({ text: node.head.text, node })
    for (const span of node.templateSpans) {
      collectClassStrings(span.expression, out)
      out.push({ text: span.literal.text, node: span.literal })
    }
    return
  }
  ts.forEachChild(node, (child) => collectClassStrings(child, out))
}

function collectNonJsxClassStrings(node, out) {
  if (!node) return
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    out.push({ text: node.text, node })
    return
  }
  if (ts.isTemplateExpression(node)) {
    out.push({ text: node.head.text, node })
    for (const span of node.templateSpans) {
      collectNonJsxClassStrings(span.expression, out)
      out.push({ text: span.literal.text, node: span.literal })
    }
    return
  }
  ts.forEachChild(node, (child) => collectNonJsxClassStrings(child, out))
}

export function auditSource(source, file) {
  const isCss = file.endsWith(".css")
  const hard = []
  const advisory = []

  if (isCss) {
    const lines = source.split("\n")
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (/linear-gradient\(|radial-gradient\(/.test(line) && !file.includes("shells/css-art.css")) {
        advisory.push(`${file}:${i + 1}: [advisory:css-gradient] avoid decorative CSS gradients`)
      }
    }
    return { hard, advisory, counted: [] }
  }

  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const isSkeletonFile = file === "packages/ui/src/components/skeleton.tsx"

  function visit(node, inMenuItem = false, inModal = false) {
    // 1. Forbidden Sparkles / IconSparkles imports
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      for (const spec of node.importClause.namedBindings.elements) {
        const imported = spec.propertyName?.text ?? spec.name.text
        if (imported === "Sparkles" || imported === "IconSparkles" || imported === "SparklesIcon") {
          hard.push(`${file}:${lineOf(ast, spec)}: [no-sparkles] do not use ${imported}; pick a semantic icon`)
        }
      }
    }

    // 2. JSX elements
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast)

      if (inModal && ts.isJsxSelfClosingElement(node) && MODAL_ROOT_TAGS.has(tag)) {
        hard.push(`${file}:${lineOf(ast, node)}: [no-nested-modals] never nest <${tag}> inside another modal`)
      }

      if (tag === "Sparkles" || tag === "IconSparkles" || tag === "SparklesIcon") {
        hard.push(`${file}:${lineOf(ast, node)}: [no-sparkles] do not render <${tag}>`)
      }

      if (tag === "linearGradient" || tag === "radialGradient") {
        hard.push(`${file}:${lineOf(ast, node)}: [no-gradients] avoid decorative SVG <${tag}>`)
      }

      if (tag === "Line" || tag === "Area") {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.name.getText(ast) === "type") {
            const val = stringLiteralText(attr.initializer)
            if (val && CURVED_CHART_TYPES.has(val)) {
              hard.push(
                `${file}:${lineOf(ast, attr)}: [no-curved-charts] use straight lines (type="linear" or type="step") instead of "${val}"`,
              )
            }
          }
        }
      }

      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr)) continue
        const attrName = attr.name.getText(ast)
        if (attrName === "className" || attrName === "class") {
          const strings = []
          collectClassStrings(attr.initializer, strings)
          for (const { text, node: strNode } of strings) {
            if (BORDER_LEFT_ACCENT_RE.test(text) && !NEUTRAL_BLOCKQUOTE_RE.test(text)) {
              hard.push(
                `${file}:${lineOf(ast, strNode)}: [no-colored-left-border] never use a colored left border as an accent`,
              )
            }
            if (GRADIENT_CLASS_RE.test(text)) {
              hard.push(`${file}:${lineOf(ast, strNode)}: [no-gradients] avoid gradient classes`)
            }
            if (/\banimate-ping\b/.test(text) || (!isSkeletonFile && /\banimate-pulse\b/.test(text))) {
              hard.push(`${file}:${lineOf(ast, strNode)}: [no-pulsing-dots] avoid pulsing/pinging animations`)
            }
            if (ACTIVE_FONT_WEIGHT_RE.test(text)) {
              hard.push(
                `${file}:${lineOf(ast, strNode)}: [no-active-font-weight-shift] do not change font weight on active/selected states`,
              )
            }
            if (/\buppercase\b/.test(text)) {
              hard.push(`${file}:${lineOf(ast, strNode)}: [no-uppercase-eyebrow] avoid all-caps/eyebrow labels`)
            }
            if ((inMenuItem || MENU_ITEM_TAGS.has(tag)) && /\bfont-mono\b/.test(text)) {
              hard.push(
                `${file}:${lineOf(ast, strNode)}: [no-mono-in-menus] dropdown and menu options must use the body font`,
              )
            }
          }
        }
      }

      if (tag === "Button" || tag === "button") {
        // Handled when visiting parent JsxElement below
      }
    }

    // 3. Generic "Submit" button label + nested modal roots
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(ast)
      if (inModal && MODAL_ROOT_TAGS.has(tag)) {
        hard.push(`${file}:${lineOf(ast, node)}: [no-nested-modals] never nest <${tag}> inside another modal`)
      }
      if (tag === "Button" || tag === "button") {
        const directText = node.children
          .filter((c) => ts.isJsxText(c))
          .map((c) => c.getText(ast).trim())
          .join(" ")
          .trim()
        if (directText === "Submit") {
          hard.push(
            `${file}:${lineOf(ast, node)}: [no-generic-submit] button label must name the exact action, not "Submit"`,
          )
        }
      }
    }

    // 4. Class strings assigned to variables (e.g. `const activeItem = "... font-semibold ..."`)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const varName = node.name.text
      const strings = []
      collectNonJsxClassStrings(node.initializer, strings)
      for (const { text, node: strNode } of strings) {
        if (BORDER_LEFT_ACCENT_RE.test(text) && !NEUTRAL_BLOCKQUOTE_RE.test(text)) {
          hard.push(
            `${file}:${lineOf(ast, strNode)}: [no-colored-left-border] never use a colored left border as an accent`,
          )
        }
        if (GRADIENT_CLASS_RE.test(text)) {
          hard.push(`${file}:${lineOf(ast, strNode)}: [no-gradients] avoid gradient classes`)
        }
        if (ACTIVE_FONT_WEIGHT_RE.test(text)) {
          hard.push(
            `${file}:${lineOf(ast, strNode)}: [no-active-font-weight-shift] do not change font weight on active/selected states`,
          )
        }
        if (/(?:active|selected)/i.test(varName) && /\bfont-(?:semibold|bold)\b/.test(text)) {
          hard.push(
            `${file}:${lineOf(ast, strNode)}: [no-active-font-weight-shift] avoid font-weight changes on active/selected variable "${varName}"`,
          )
        }
      }
    }

    // 5. Advisory: middot / bullet / pipe separators in JSX text
    if (ts.isJsxText(node)) {
      const text = node.getText(ast)
      if (/[·•]/.test(text) || /\s\|\s/.test(text)) {
        advisory.push(
          `${file}:${lineOf(ast, node)}: [advisory:separator-char] avoid joining words with separator characters`,
        )
      }
    }

    const nextInMenuItem =
      inMenuItem ||
      (ts.isJsxElement(node) && MENU_ITEM_TAGS.has(node.openingElement.tagName.getText(ast)))
    const nextInModal =
      inModal ||
      (ts.isJsxElement(node) && MODAL_ROOT_TAGS.has(node.openingElement.tagName.getText(ast)))
    ts.forEachChild(node, (child) => visit(child, nextInMenuItem, nextInModal))
  }

  visit(ast, false, false)
  return { hard, advisory, counted: countedFindings(source, file) }
}

async function scan(directory) {
  const hard = []
  const advisory = []
  const counted = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`
    if (file === "packages/ui/src/native") continue
    if (entry.isDirectory()) {
      const sub = await scan(file)
      hard.push(...sub.hard)
      advisory.push(...sub.advisory)
      counted.push(...sub.counted)
    } else if (/\.(?:tsx?|css)$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file)) {
      const result = auditSource(await readFile(path.join(frontend, file), "utf8"), file)
      hard.push(...result.hard)
      advisory.push(...result.advisory)
      counted.push(...result.counted)
    }
  }
  return { hard, advisory, counted }
}

function runSelfTest() {
  assert.equal(
    auditSource('import { Sparkles } from "lucide-react"\nconst x = <Sparkles />', "a.tsx").hard.length,
    2,
  )
  assert.equal(
    auditSource('const x = <div className="border-l-2 border-l-primary" />', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <div className="bg-linear-to-r from-card to-transparent" />', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <div className="animate-pulse" />', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <div className="animate-pulse" />', "packages/ui/src/components/skeleton.tsx").hard.length,
    0,
  )
  assert.equal(
    auditSource('const x = <Line type="monotone" dataKey="v" />', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <Line type="linear" dataKey="v" />', "a.tsx").hard.length,
    0,
  )
  assert.equal(
    auditSource('const x = <button className="data-active:font-semibold">Tab</button>', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const activeItem = "bg-muted font-semibold"', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <Button>Submit</Button>', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <Button>Create invoice</Button>', "a.tsx").hard.length,
    0,
  )
  assert.equal(
    auditSource('const x = <SelectItem value="a" className="font-mono">Code</SelectItem>', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <Dialog><AlertDialog><div /></AlertDialog></Dialog>', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <p className="text-xs uppercase tracking-wide">Eyebrow</p>', "a.tsx").hard.length,
    1,
  )
  assert.equal(
    auditSource('const x = <span>One · Two</span>', "a.tsx").advisory.length,
    1,
  )
  const rules = (className, file = "a.tsx") => auditSource(`const x = <div className="${className}" />`, file).counted.map((finding) => finding.rule)
  assert.deepEqual(rules("rounded-(--panel-radius) border border-border p-(--panel-padding) text-sm focus-visible:ring-2 focus-visible:ring-ring"), [])
  assert.deepEqual(rules("border p-4"), ["panel-padding"])
  assert.deepEqual(rules("p-4"), [])
  assert.deepEqual(rules("rounded rounded-lg rounded-full rounded-t-md"), ["corner", "corner"])
  assert.deepEqual(rules("rounded-2xl", "packages/ui/src/components/sidebar.tsx"), [])
  assert.deepEqual(rules("border-b border-border/60"), ["faded-border"])
  assert.deepEqual(rules("focus-visible:ring-ring/50 focus-visible:ring-1"), ["faint-focus", "faint-focus"])
  assert.deepEqual(rules("text-lg text-[13px] text-xl text-[color:red]"), ["text-size", "text-size"])
  assert.deepEqual(compareCounts({ corner: 2 }, { corner: 2 }), [])
  assert.match(compareCounts({ corner: 3 }, { corner: 2 }).join(), /3 uses, 2 allowed/)
  assert.match(compareCounts({ corner: 1 }, { corner: 2 }).join(), /down from 2 to 1/)
  console.log("UI principles guard: 26 self-tests passed")
}

if (process.argv.includes("--self-test")) {
  runSelfTest()
} else {
  const showAdvisory = process.argv.includes("--report")
  const results = await Promise.all(roots.map(scan))
  const hard = results.flatMap((r) => r.hard)
  const advisory = results.flatMap((r) => r.advisory)

  const counted = results.flatMap((r) => r.counted)
  const counts = Object.fromEntries(Object.keys(COUNTED_RULES).map((rule) => [rule, counted.filter((finding) => finding.rule === rule).length]))
  const baseline = JSON.parse(await readFile(baselinePath, "utf8"))

  if (process.argv.includes("--lower-baseline")) {
    const lowered = Object.fromEntries(Object.entries(counts).map(([rule, count]) => [rule, Math.min(count, baseline[rule] ?? 0)]))
    await writeFile(baselinePath, `${JSON.stringify(lowered, null, 2)}\n`)
    Object.assign(baseline, lowered)
  }
  hard.push(...compareCounts(counts, baseline))

  if (showAdvisory) {
    console.log(`Advisory findings (${advisory.length}):`)
    console.log(advisory.join("\n"))
    console.log(`Counted findings (${counted.length}):`)
    console.log(counted.map((finding) => finding.text).join("\n"))
  }

  if (hard.length) {
    console.error(`UI principles hard violations (${hard.length}):`)
    console.error(hard.join("\n"))
    process.exitCode = 1
  } else {
    console.log(
      `UI principles guard passed (0 hard violations; ${advisory.length} advisory items tracked via --report)`,
    )
  }
}
