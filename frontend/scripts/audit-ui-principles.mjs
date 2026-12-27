import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const roots = ["packages/ui/src", "web/app", "web/components"]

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
    return { hard, advisory }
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
  return { hard, advisory }
}

async function scan(directory) {
  const hard = []
  const advisory = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`
    if (file === "packages/ui/src/native") continue
    if (entry.isDirectory()) {
      const sub = await scan(file)
      hard.push(...sub.hard)
      advisory.push(...sub.advisory)
    } else if (/\.(?:tsx?|css)$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file)) {
      const result = auditSource(await readFile(path.join(frontend, file), "utf8"), file)
      hard.push(...result.hard)
      advisory.push(...result.advisory)
    }
  }
  return { hard, advisory }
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
  console.log("UI principles guard: 15 self-tests passed")
}

if (process.argv.includes("--self-test")) {
  runSelfTest()
} else {
  const showAdvisory = process.argv.includes("--report")
  const results = await Promise.all(roots.map(scan))
  const hard = results.flatMap((r) => r.hard)
  const advisory = results.flatMap((r) => r.advisory)

  if (showAdvisory && advisory.length) {
    console.log(`Advisory findings (${advisory.length}):`)
    console.log(advisory.join("\n"))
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
