import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const roots = ["packages/ui/src", "web/app", "web/components", "web/lib"]
const excludedDirectories = new Set(["(dev)", "dev", "tests", "__tests__", "fixtures", "__fixtures__", "node_modules"])
const uiComponents = "packages/ui/src/components"
const dialog = `${uiComponents}/dialog.tsx`
const alertDialog = `${uiComponents}/alert-dialog.tsx`
const sheet = `${uiComponents}/sheet.tsx`
const dialogContentOwners = new Set([dialog, `${uiComponents}/erp-modal.tsx`])
// The workspace tool host shares one mounted popup across docked and fullscreen modes.
const dialogPrimitiveOwners = new Set([dialog, sheet, "packages/ui/src/pages/workspace-tool-surface.tsx"])
const primitiveBarrels = new Set(["@base-ui/react", "@base-ui-components/react", "radix-ui"])
const directPrimitive = /^(?:@base-ui(?:-components)?\/react\/|@radix-ui\/react-)(dialog|alert-dialog)(?:\/|$)/

function excluded(file) {
  return file === "packages/ui/src/native" ||
    file.startsWith("packages/ui/src/native/") ||
    file.split("/").some(part => excludedDirectories.has(part)) ||
    /\.(test|spec)\.tsx?$/.test(file)
}

function primitiveName(name) {
  if (name === "Dialog") return "dialog"
  if (name === "AlertDialog") return "alert-dialog"
  return undefined
}

function violations(source, file) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const found = []
  const legacyBindings = new Set()
  const primitiveNamespaces = new Set()
  const canUseDialogContent = dialogContentOwners.has(file)
  const report = (node, message) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    found.push(`${file}:${line + 1}: ${message}`)
  }
  const checkPrimitive = (node, primitive) => {
    if (primitive === "dialog" && dialogPrimitiveOwners.has(file)) return
    if (primitive === "alert-dialog" && file === alertDialog) return
    report(node, "import the shared ERP modal, sheet or alert dialog from @lumiere/ui")
  }

  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
    const module = statement.moduleSpecifier.text
    const primitive = directPrimitive.exec(module)?.[1]
    if (primitive) checkPrimitive(statement, primitive)

    const bindings = statement.importClause?.namedBindings
    const primitiveBarrel = primitiveBarrels.has(module)
    if (primitiveBarrel && bindings && ts.isNamespaceImport(bindings)) {
      primitiveNamespaces.add(bindings.name.text)
    }
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const entry of bindings.elements) {
      if (entry.isTypeOnly) continue
      const imported = (entry.propertyName ?? entry.name).text
      if (imported === "DialogContent" && !canUseDialogContent) {
        legacyBindings.add(entry.name.text)
        report(entry, "import ErpModal or ErpModalContent from @lumiere/ui/components/erp-modal")
      }
      const namedPrimitive = primitiveBarrel && primitiveName(imported)
      if (namedPrimitive) checkPrimitive(entry, namedPrimitive)
    }
  }

  const checkContent = (node, target) => {
    const name = ts.isPropertyAccessExpression(target) ? target.name.text : target.getText(ast)
    if (name === "DialogContent" && !canUseDialogContent && !legacyBindings.has(target.getText(ast))) {
      report(node, "render ErpModal or ErpModalContent from @lumiere/ui/components/erp-modal")
    }
  }

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      checkContent(node, node.tagName)
      if (node.tagName.getText(ast) === "dialog") {
        report(node, "use the shared builder for modal markup")
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(ast) === "role") {
      const value = node.initializer
      const role = value && ts.isJsxExpression(value) ? value.expression : value
      if (role && ts.isStringLiteralLike(role) && /^(dialog|alertdialog)$/.test(role.text)) {
        report(node, "use the shared builder for modal roles")
      }
    }
    if (ts.isPropertyAccessExpression(node) && primitiveNamespaces.has(node.expression.getText(ast))) {
      const primitive = primitiveName(node.name.text)
      if (primitive) checkPrimitive(node, primitive)
    }
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = node.expression.getText(ast)
      const [target] = node.arguments
      if (/(^|\.)createElement$/.test(callee)) {
        checkContent(node, target)
        if (ts.isStringLiteralLike(target) && target.text === "dialog") {
          report(node, "use the shared builder for modal markup")
        }
      }
      if ((callee === "import" || callee === "require") && ts.isStringLiteralLike(target)) {
        const primitive = directPrimitive.exec(target.text)?.[1]
        if (primitive) checkPrimitive(node, primitive)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return found
}

async function scan(directory) {
  const found = []
  for (const entry of await readdir(path.join(frontend, directory), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`
    if (excluded(file)) continue
    if (entry.isDirectory()) found.push(...await scan(file))
    else if (/\.tsx?$/.test(file)) found.push(...violations(await readFile(path.join(frontend, file), "utf8"), file))
  }
  return found
}

if (process.argv.includes("--self-test")) {
  const app = "web/app/example.tsx"
  const cases = [
    ['import { DialogContent as Popup } from "@lumiere/ui"; const view = <Popup />', app, 1],
    ['import * as Ui from "@lumiere/ui"; const view = <Ui.DialogContent />', app, 1],
    ['const view = React.createElement(DialogContent)', app, 1],
    ['const view = <DialogContent />', app, 1],
    ['const view = <dialog open />', app, 1],
    ['const view = <div role={"alertdialog"} />', app, 1],
    ['const view = createElement("dialog", { open: true })', app, 1],
    ['import { Dialog } from "@base-ui/react/dialog"', app, 1],
    ['import { AlertDialog as Confirm } from "radix-ui"', app, 1],
    ['import * as Base from "@base-ui/react"; const view = <Base.Dialog.Root />', app, 1],
    ['const dialog = import("@radix-ui/react-alert-dialog")', app, 1],
    ['import { Dialog } from "@base-ui/react/dialog"', dialog, 0],
    ['import { Dialog as Primitive } from "@base-ui/react/dialog"', sheet, 0],
    ['import { AlertDialog } from "@base-ui/react/alert-dialog"', alertDialog, 0],
    ['import { DialogContent } from "./dialog"; const view = <DialogContent />', `${uiComponents}/erp-modal.tsx`, 0],
    ['import type { DialogContent } from "@lumiere/ui"', app, 0],
    ['const view = <ErpModalContent className="viewer"><SheetContent /><AlertDialogContent /></ErpModalContent>', app, 0],
    ['const control = document.querySelector(\'[role="dialog"]\'); const view = <p role="alert" />', app, 0],
  ]
  for (const [source, file, expected] of cases) assert.equal(violations(source, file).length, expected, source)
  for (const file of ["packages/ui/src/native/primitives/dialog.tsx", "web/app/(dev)/page.tsx", "web/lib/example.test.ts"]) {
    assert.equal(excluded(file), true, file)
  }
  assert.equal(excluded("web/app/(modules)/page.tsx"), false)
  console.log("ERP modal guard: 22 self-tests passed")
} else {
  const found = (await Promise.all(roots.map(scan))).flat()
  if (found.length) {
    console.error(found.sort().join("\n"))
    process.exitCode = 1
  } else {
    console.log("ERP modal guard passed (production web and UI source)")
  }
}
