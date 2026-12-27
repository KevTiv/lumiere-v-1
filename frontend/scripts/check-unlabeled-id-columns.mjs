import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const uiEntityConfigDir = "packages/ui/src/lib"
const modulesRoot = "web/app/(modules)"
const excludedDirectories = new Set(["(dev)", "dev", "tests", "__tests__", "fixtures", "__fixtures__", "node_modules"])

const ID_COLUMN_KEY = /[A-Za-z]Id$/

/**
 * Matches `useScopedEntityTableConfig` in `packages/ui/src/entity-views/entity-view.tsx`:
 * `EntityLabelsProvider` auto-labels a column when `!column.render`, `!column.inlineEdit`,
 * and `column.type` is unset, `"number"`, or `"text"`.
 */
const AUTO_LABEL_COMPATIBLE_TYPES = new Set(["", "number", "text"])

/**
 * Explicit ratchet allowlist of pre-existing unlabeled visible `*Id` table columns.
 *
 * Rules:
 * - New files or new unlabeled `*Id` columns fail immediately.
 * - Increasing a file's count for a key fails immediately.
 * - Fixing a column (adding `render`, wiring `EntityLabelsProvider`, or hiding via `defaultHidden`)
 *   causes a stale-allowlist failure so the count is tightened permanently.
 */
const ALLOWLIST = {
  "packages/ui/src/lib/helpdesk-entity-configs.ts": { stageId: 1, teamId: 2 },
  "packages/ui/src/lib/hr-entity-configs.ts": {
    companyId: 1,
    cycleId: 2,
    departmentId: 2,
    employeeId: 7,
    leaveTypeId: 1,
    managerId: 1,
    parentId: 1,
    planId: 1,
    structureId: 1,
  },
  "packages/ui/src/lib/inventory-entity-configs.ts": {
    documentId: 1,
    locationDestId: 1,
    locationId: 4,
    parentId: 1,
    pickingId: 1,
    pickingTypeId: 1,
    productId: 8,
    teamId: 2,
    uomId: 1,
  },
  "packages/ui/src/lib/manufacturing-entity-configs.ts": {
    bomId: 2,
    childBomId: 1,
    productId: 2,
    productTmplId: 2,
    productUomId: 2,
    routingId: 1,
  },
  "packages/ui/src/lib/messages-entity-configs.ts": { partnerId: 1, resId: 3 },
  "packages/ui/src/lib/pos-entity-configs.ts": { companyId: 1, configId: 1 },
  "packages/ui/src/lib/proposals-entity-configs.ts": { ownerId: 1, projectId: 1, saleOrderId: 1 },
  "packages/ui/src/lib/purchasing-entity-configs.ts": {
    countryId: 1,
    creditMoveId: 1,
    orderId: 1,
    pickingId: 1,
    purchaseOrderId: 2,
    requisitionId: 1,
    rfqId: 1,
    taxId: 1,
  },
  "packages/ui/src/lib/sales-entity-configs.ts": {
    backorderId: 1,
    carrierId: 1,
    creditMoveId: 1,
    orderId: 1,
    pickingId: 1,
    pricelistId: 1,
    saleOrderId: 1,
    saleOrderLineId: 1,
  },
  "packages/ui/src/lib/subscriptions-entity-configs.ts": {
    creditNoteMoveId: 1,
    eventId: 2,
    prorationMoveId: 1,
    scheduleId: 1,
  },
  "packages/ui/src/lib/workflows-entity-configs.ts": {
    companyId: 1,
    instanceId: 3,
    planId: 1,
    sourceWorkflowVersionId: 1,
    subjectId: 1,
    targetWorkflowVersionId: 1,
    workflowId: 3,
    workflowVersionId: 1,
  },
  "web/app/(modules)/manufacturing/manufacturing-cost-readback.tsx": {
    productivityId: 1,
    workcenterId: 1,
    workorderId: 1,
  },
  "web/app/(modules)/manufacturing/manufacturing-cost-settings.tsx": {
    currencyId: 1,
    workcenterId: 1,
  },
  "web/app/(modules)/purchasing/tabs/use-purchasing-order-configs.tsx": {
    orderId: 1,
  },
  "web/app/(modules)/purchasing/tabs/use-purchasing-secondary-configs.tsx": {
    vendorBillId: 1,
  },
}

function excluded(file) {
  return file.split("/").some((part) => excludedDirectories.has(part)) ||
    /\.(test|spec)\.tsx?$/.test(file)
}

function getProperty(obj, name) {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) ||
      ts.isShorthandPropertyAssignment(prop) ||
      ts.isMethodDeclaration(prop)
    ) {
      const propName = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null
      if (propName === name) return prop
    }
  }
  return null
}

function getStringLiteralValue(prop) {
  if (!prop || !ts.isPropertyAssignment(prop)) return null
  if (ts.isStringLiteral(prop.initializer) || ts.isNoSubstitutionTemplateLiteral(prop.initializer)) {
    return prop.initializer.text
  }
  return null
}

function isTrueBooleanProperty(prop) {
  return Boolean(prop && ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.TrueKeyword)
}

function extractEntityLabelKeys(source, file) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const keys = new Set()

  function collectObjectKeys(node) {
    if (ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if (
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
        ) {
          keys.add(prop.name.text)
        }
      }
    }
    ts.forEachChild(node, collectObjectKeys)
  }

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "entityLabels" &&
      node.initializer
    ) {
      collectObjectKeys(node.initializer)
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (node.tagName.getText(ast) === "EntityLabelsProvider") {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.name.getText(ast) === "value" && attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
            collectObjectKeys(attr.initializer.expression)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(ast)
  return keys
}

function inferModuleName(file) {
  const uiMatch = file.match(/^packages\/ui\/src\/lib\/([a-z0-9-]+)-entity-configs(?:\.[^/]+)?\.ts$/)
  if (uiMatch) return uiMatch[1]
  const webMatch = file.match(/^web\/app\/\(modules\)\/([^/]+)\//)
  if (webMatch) return webMatch[1]
  return null
}

function isDynamicDetailRoute(file) {
  return /\/\[[^/]+\]\//.test(file)
}

function inspectColumns(source, file, providedLabelKeys) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const unlabeled = []
  const autoLabeled = []

  function inspectColumnArray(arrayNode) {
    for (const el of arrayNode.elements) {
      if (!ts.isObjectLiteralExpression(el)) continue
      const key = getStringLiteralValue(getProperty(el, "key"))
      if (!key || !ID_COLUMN_KEY.test(key)) continue
      // Only treat as an EntityColumn if it defines `label` (or sits in a `columns` property).
      const hasRender = Boolean(getProperty(el, "render"))
      const isHidden = isTrueBooleanProperty(getProperty(el, "defaultHidden")) || isTrueBooleanProperty(getProperty(el, "hidden"))
      if (hasRender || isHidden) continue

      const colType = getStringLiteralValue(getProperty(el, "type")) ?? ""
      const hasInlineEdit = Boolean(getProperty(el, "inlineEdit"))
      const { line } = ast.getLineAndCharacterOfPosition(el.getStart(ast))
      const entry = { file, line: line + 1, key }

      if (
        providedLabelKeys.has(key) &&
        AUTO_LABEL_COMPATIBLE_TYPES.has(colType) &&
        !hasInlineEdit
      ) {
        autoLabeled.push(entry)
      } else {
        unlabeled.push(entry)
      }
    }
  }

  function visit(node) {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "columns" &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      inspectColumnArray(node.initializer)
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /columns$/i.test(node.name.text) &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      const hasColumnShape = node.initializer.elements.some(
        (el) => ts.isObjectLiteralExpression(el) && getProperty(el, "key") && getProperty(el, "label"),
      )
      if (hasColumnShape) inspectColumnArray(node.initializer)
    }
    ts.forEachChild(node, visit)
  }

  visit(ast)
  return { unlabeled, autoLabeled }
}

function evaluateAllowlist(findings, allowlist) {
  const actualByFile = new Map()
  for (const item of findings) {
    if (!actualByFile.has(item.file)) actualByFile.set(item.file, new Map())
    const counts = actualByFile.get(item.file)
    counts.set(item.key, (counts.get(item.key) ?? 0) + 1)
  }

  const violations = []
  for (const [file, keyCounts] of [...actualByFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const allowedFile = allowlist[file]
    for (const [key, count] of [...keyCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const allowedCount = allowedFile?.[key]
      if (allowedCount === undefined) {
        const lines = findings.filter((f) => f.file === file && f.key === key).map((f) => f.line).join(", ")
        violations.push(
          `${file}:${lines}: visible "${key}" column has no custom render formatter and is not resolved by EntityLabelsProvider`,
        )
      } else if (count > allowedCount) {
        violations.push(
          `${file}: visible "${key}" column count increased from allowlisted ${allowedCount} to ${count}`,
        )
      }
    }
  }

  for (const [file, allowedKeys] of Object.entries(allowlist).sort(([a], [b]) => a.localeCompare(b))) {
    const actualKeys = actualByFile.get(file)
    for (const [key, allowedCount] of Object.entries(allowedKeys).sort(([a], [b]) => a.localeCompare(b))) {
      const count = actualKeys?.get(key) ?? 0
      if (count < allowedCount) {
        violations.push(
          `${file}: allowlist entry for "${key}" can be tightened from ${allowedCount} to ${count} (update ALLOWLIST in check-unlabeled-id-columns.mjs)`,
        )
      }
    }
  }

  return violations
}

async function listFiles(directory, filter) {
  const files = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`
    if (excluded(file)) continue
    if (entry.isDirectory()) files.push(...(await listFiles(file, filter)))
    else if (filter(file)) files.push(file)
  }
  return files
}

async function collectModuleLabels() {
  const moduleRootLabels = new Map()
  const fileLocalLabels = new Map()
  const moduleFiles = await listFiles(modulesRoot, (file) => /\.tsx?$/.test(file))

  for (const file of moduleFiles) {
    const source = await readFile(path.join(frontend, file), "utf8")
    if (!source.includes("entityLabels") && !source.includes("EntityLabelsProvider")) continue
    const keys = extractEntityLabelKeys(source, file)
    if (!keys.size) continue
    fileLocalLabels.set(file, keys)
    if (!isDynamicDetailRoute(file)) {
      const mod = inferModuleName(file)
      if (mod) {
        if (!moduleRootLabels.has(mod)) moduleRootLabels.set(mod, new Set())
        const target = moduleRootLabels.get(mod)
        for (const key of keys) target.add(key)
      }
    }
  }

  return { moduleRootLabels, fileLocalLabels }
}

if (process.argv.includes("--self-test")) {
  const sampleFile = "packages/ui/src/lib/sales-entity-configs.ts"

  // 1. Unlabeled visible *Id columns are flagged
  const r1 = inspectColumns(
    `export const cfg = {
      columns: [
        { key: "partnerId", label: "Customer" },
        { key: "productId", label: "Product", type: "number" },
        { key: "name", label: "Name" },
        { key: "id", label: "ID" },
      ],
    }`,
    sampleFile,
    new Set(),
  )
  assert.equal(r1.unlabeled.length, 2)
  assert.deepEqual(r1.unlabeled.map((u) => u.key), ["partnerId", "productId"])

  // 2. Custom render and defaultHidden pass
  const r2 = inspectColumns(
    `export const cfg = {
      columns: [
        { key: "partnerId", label: "Customer", render: (v) => String(v) },
        { key: "companyId", label: "Company", defaultHidden: true },
        { key: "currencyId", label: "Currency", render(v) { return String(v) } },
      ],
    }`,
    sampleFile,
    new Set(),
  )
  assert.equal(r2.unlabeled.length, 0)

  // 3. EntityLabelsProvider auto-labeling passes for compatible types without inlineEdit
  const r3 = inspectColumns(
    `export const cfg = {
      columns: [
        { key: "partnerId", label: "Customer" },
        { key: "productId", label: "Product", type: "text" },
        { key: "currencyId", label: "Currency", type: "badge" },
        { key: "orderId", label: "Order", inlineEdit: { kind: "text", save: async () => {} } },
      ],
    }`,
    sampleFile,
    new Set(["partnerId", "productId", "currencyId", "orderId"]),
  )
  assert.deepEqual(r3.autoLabeled.map((u) => u.key), ["partnerId", "productId"])
  assert.deepEqual(r3.unlabeled.map((u) => u.key), ["currencyId", "orderId"])

  // 4. EntityLabels extraction from useMemo and JSX
  const labels = extractEntityLabelKeys(
    `const entityLabels = useMemo(() => ({ partnerId: m1, productId: m2 }), [])
     export const view = <EntityLabelsProvider value={{ currencyId: m3 }} />`,
    "web/app/(modules)/sales/sales-client.tsx",
  )
  assert.deepEqual([...labels].sort(), ["currencyId", "partnerId", "productId"])

  // 5. Ratchet evaluation: match, new violation, count increase, stale allowlist
  assert.deepEqual(evaluateAllowlist([{ file: sampleFile, line: 10, key: "orderId" }], { [sampleFile]: { orderId: 1 } }), [])
  assert.equal(evaluateAllowlist([{ file: sampleFile, line: 10, key: "partnerId" }], {}).length, 1)
  assert.equal(
    evaluateAllowlist(
      [{ file: sampleFile, line: 10, key: "orderId" }, { file: sampleFile, line: 20, key: "orderId" }],
      { [sampleFile]: { orderId: 1 } },
    ).length,
    1,
  )
  assert.equal(evaluateAllowlist([], { [sampleFile]: { orderId: 1 } }).length, 1)

  assert.equal(excluded("packages/ui/src/lib/purchasing-entity-configs.test.ts"), true)
  assert.equal(excluded("packages/ui/src/lib/purchasing-entity-configs.ts"), false)
  console.log("Unlabeled *Id columns guard: 12 self-tests passed")
} else {
  const { moduleRootLabels, fileLocalLabels } = await collectModuleLabels()
  const configFiles = [
    ...(await listFiles(uiEntityConfigDir, (file) => /-entity-configs.*\.ts$/.test(file))),
    ...(await listFiles(modulesRoot, (file) => /\.tsx?$/.test(file))),
  ]

  const unlabeled = []
  const autoLabeled = []

  for (const file of configFiles) {
    const source = await readFile(path.join(frontend, file), "utf8")
    const mod = inferModuleName(file)
    const provided = new Set()
    if (isDynamicDetailRoute(file)) {
      for (const key of fileLocalLabels.get(file) ?? []) provided.add(key)
    } else if (mod) {
      for (const key of moduleRootLabels.get(mod) ?? []) provided.add(key)
    }
    const result = inspectColumns(source, file, provided)
    unlabeled.push(...result.unlabeled)
    autoLabeled.push(...result.autoLabeled)
  }

  const violations = evaluateAllowlist(unlabeled, ALLOWLIST)
  if (violations.length) {
    console.error(violations.join("\n"))
    process.exitCode = 1
  } else {
    console.log(
      `Unlabeled *Id columns guard passed (${autoLabeled.length} auto-labeled via EntityLabelsProvider, ${unlabeled.length} tracked in allowlist ratchet)`,
    )
  }
}
