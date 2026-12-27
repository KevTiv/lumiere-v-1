import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const frontend = fileURLToPath(new URL("../", import.meta.url))
const roots = ["web/app/(modules)"]
const excludedDirectories = new Set(["(dev)", "dev", "tests", "__tests__", "fixtures", "__fixtures__", "node_modules"])

const SUBMIT_FN_NAME = /^(handleFormSubmit|submit\w*Form)$/
const SUBMIT_HOOK_NAME = /^use\w*FormSubmit$/
const SAVE_CALL_PATTERN = /\.(mutateAsync|mutate|execute|submit)\s*\(/
const DISPATCH_CONDITION_PATTERN = /\b(action|formAction|tabId|history|unlockAfter|kind|type|op|modal|quickActionForm|rowAction|lifecycleModal|active|current|onActivationSaved)\b/

function excluded(file) {
  return file.split("/").some((part) => excludedDirectories.has(part)) ||
    /\.(test|spec)\.tsx?$/.test(file)
}

function containsAwait(node) {
  let found = false
  function walk(n) {
    if (found || (n !== node && ts.isFunctionLike(n))) return
    if (ts.isAwaitExpression(n)) {
      found = true
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(node)
  return found
}

function containsSaveCall(node, ast) {
  let found = false
  function walk(n) {
    if (found || (n !== node && ts.isFunctionLike(n))) return
    if (ts.isCallExpression(n)) {
      const text = n.expression.getText(ast)
      if (/(^|\.)(mutateAsync|mutate|execute|submit)$/.test(text) || /^uploadAndRegister/.test(text)) {
        found = true
        return
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(node)
  return found
}

function containsThrow(node) {
  let found = false
  function walk(n) {
    if (found || (n !== node && ts.isFunctionLike(n))) return
    if (ts.isThrowStatement(n)) {
      found = true
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(node)
  return found
}

function isBareReturnBlock(stmt) {
  if (ts.isReturnStatement(stmt)) return !stmt.expression
  if (ts.isBlock(stmt)) {
    const last = stmt.statements[stmt.statements.length - 1]
    if (!last || !ts.isReturnStatement(last) || last.expression) return false
    return !containsThrow(stmt) && !containsAwait(stmt)
  }
  return false
}

function isDispatchIf(ifStmt, ast) {
  const condText = ifStmt.expression.getText(ast)
  return DISPATCH_CONDITION_PATTERN.test(condText)
}

function referencesLocalParamVar(expr, localVars, ast) {
  let matched = false
  function walk(n) {
    if (matched) return
    if (ts.isIdentifier(n) && localVars.has(n.text)) {
      matched = true
      return
    }
    ts.forEachChild(n, walk)
  }
  walk(expr)
  return matched || /\bparams\b/i.test(expr.getText(ast))
}

function collectDeclaredNames(stmt, target) {
  if (!ts.isVariableStatement(stmt)) return
  for (const decl of stmt.declarationList.declarations) {
    if (ts.isIdentifier(decl.name)) target.add(decl.name.text)
  }
}

function inspectSubmitFunction(fnNode, ast, file, found) {
  const report = (node, message) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast))
    found.push(`${file}:${line + 1}: ${message}`)
  }

  function checkStatements(statements, inheritedSaved, inheritedLocals) {
    let savedBefore = inheritedSaved
    const localVars = new Set(inheritedLocals)

    for (const stmt of statements) {
      collectDeclaredNames(stmt, localVars)

      if (ts.isIfStatement(stmt)) {
        const dispatch = isDispatchIf(stmt, ast)

        if (!savedBefore && isBareReturnBlock(stmt.thenStatement) && !containsSaveCall(stmt.thenStatement, ast)) {
          report(
            stmt,
            "silent early return in submit handler; throw an Error instead of returning without saving",
          )
        } else if (
          !stmt.elseStatement &&
          !dispatch &&
          containsSaveCall(stmt.thenStatement, ast) &&
          !containsThrow(stmt.thenStatement) &&
          referencesLocalParamVar(stmt.expression, localVars, ast)
        ) {
          report(
            stmt,
            `guarded save (${stmt.expression.getText(ast)}) skips saving without throwing; throw an Error when invalid`,
          )
        } else {
          // Recurse into then/else branches.
          const branchSaved = dispatch ? false : savedBefore
          const thenStmts = ts.isBlock(stmt.thenStatement)
            ? stmt.thenStatement.statements
            : [stmt.thenStatement]
          checkStatements(thenStmts, branchSaved, localVars)

          if (stmt.elseStatement) {
            const elseStmts = ts.isBlock(stmt.elseStatement)
              ? stmt.elseStatement.statements
              : [stmt.elseStatement]
            checkStatements(elseStmts, branchSaved, localVars)
          }
        }
      } else if (ts.isTryStatement(stmt)) {
        checkStatements(stmt.tryBlock.statements, savedBefore, localVars)
      } else if (ts.isBlock(stmt)) {
        checkStatements(stmt.statements, savedBefore, localVars)
      } else if (ts.isSwitchStatement(stmt)) {
        for (const clause of stmt.caseBlock.clauses) {
          checkStatements(clause.statements, false, localVars)
        }
      }

      if (containsSaveCall(stmt, ast) || containsAwait(stmt) || SAVE_CALL_PATTERN.test(stmt.getText(ast))) {
        // Only mark the outer block as having saved if the save is unconditional or happens in all paths.
        if (!ts.isIfStatement(stmt)) {
          savedBefore = true
        }
      }
    }
  }

  if (fnNode.body && ts.isBlock(fnNode.body)) {
    checkStatements(fnNode.body.statements, false, new Set())
  }
}

function violations(source, file) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const found = []

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      SUBMIT_FN_NAME.test(node.name.text) &&
      node.initializer &&
      ts.isFunctionLike(node.initializer)
    ) {
      inspectSubmitFunction(node.initializer, ast, file, found)
    }

    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      SUBMIT_FN_NAME.test(node.name.text)
    ) {
      inspectSubmitFunction(node, ast, file, found)
    }

    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      SUBMIT_HOOK_NAME.test(node.name.text) &&
      node.body
    ) {
      for (const stmt of node.body.statements) {
        if (ts.isReturnStatement(stmt) && stmt.expression && ts.isFunctionLike(stmt.expression)) {
          inspectSubmitFunction(stmt.expression, ast, file, found)
        }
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
    if (entry.isDirectory()) found.push(...(await scan(file)))
    else if (/\.tsx?$/.test(file)) {
      found.push(...violations(await readFile(path.join(frontend, file), "utf8"), file))
    }
  }
  return found
}

if (process.argv.includes("--self-test")) {
  const app = "web/app/(modules)/example/example-client.tsx"
  const cases = [
    // Violations: silent early return before saving
    [
      `const handleFormSubmit = async (_tab: string, action: string, formData: Record<string, unknown>) => {
        if (action === "createItem") {
          const params = toParams(formData)
          if (!params) return
          await createItem.mutateAsync(params)
        }
      }`,
      app,
      1,
    ],
    [
      `const handleFormSubmit = async (_tab: string, action: string, formData: Record<string, unknown>) => {
        if (action === "createItem") {
          const name = String(formData.name ?? "").trim()
          if (!name) { return }
          await createItem.mutateAsync({ name })
        }
      }`,
      app,
      1,
    ],
    // Violation: guarded save with no else/throw
    [
      `const handleFormSubmit = async (_tab: string, action: string, formData: Record<string, unknown>) => {
        if (action === "logTimesheet") {
          const p = toLogTimesheetParams(formData)
          if (p) await createTimesheet.mutateAsync(p)
        }
      }`,
      app,
      1,
    ],
    // Violation: hook returning submit handler with silent return & guarded save
    [
      `export function useInventoryFormSubmit() {
        return async (_tab: string, action: string, formData: Record<string, unknown>) => {
          if (action === "createA") {
            if (!formData.id) return
            await createA.mutateAsync(formData)
          } else if (action === "createB") {
            const params = toBParams(formData)
            if (params) {
              await createB.mutateAsync(params)
            }
          }
        }
      }`,
      "web/app/(modules)/inventory/hooks/use-inventory-form-submit.ts",
      2,
    ],
    // Allowed: throws descriptive error instead of returning
    [
      `const handleFormSubmit = async (_tab: string, action: string, formData: Record<string, unknown>) => {
        if (action === "createItem") {
          const params = toParams(formData)
          if (!params) throw new Error("Complete required fields.")
          await createItem.mutateAsync(params)
          return
        }
      }`,
      app,
      0,
    ],
    // Allowed: unmount/callback return AFTER saving
    [
      `export async function submitCrmForm(_deps: unknown, _tab: string, action: string, formData: Record<string, unknown>) {
        if (action === "createContact") {
          const params = toCreateContactParams(formData)
          if (!params) throw new Error("Name required")
          const id = await createContact.mutateAsync(params)
          if (onActivationSaved) {
            onActivationSaved(id)
            return
          }
        }
      }`,
      "web/app/(modules)/crm/lib/crm-form-submit.ts",
      0,
    ],
    // Allowed: returns a mutation promise on history branch
    [
      `const handleFormSubmit = async (action: string, formData: Record<string, unknown>, history?: unknown) => {
        if (action === "createActivity") {
          const p = toParams(formData)
          if (!p) throw new Error("Incomplete")
          if (history) return createWithReceipt(history, () => createActivity.mutateAsync(p))
          await createActivity.mutateAsync(p)
          return
        }
      }`,
      app,
      0,
    ],
    // Allowed: async confirmation branch with post-await unmount guard and trailing return
    [
      `const handleFormSubmit = async (_tab: string, action: string, formData: Record<string, unknown>) => {
        if (action === "createMessage") {
          if (pendingAttempt) {
            const effect = await confirmPostedMessage(pendingAttempt)
            if (!effect) throw new Error("Unconfirmed")
            if (!active.current) return
            await refresh()
            return
          }
          await postMessage.mutateAsync(formData)
        }
      }`,
      app,
      0,
    ],
  ]

  for (const [source, file, expected] of cases) {
    const actual = violations(source, file)
    assert.equal(actual.length, expected, `Expected ${expected}, got ${actual.length}: ${actual.join("; ")}\n${source}`)
  }
  for (const file of [
    "web/app/(modules)/hr/hr-client.test.ts",
    "web/app/(modules)/hr/__tests__/submit.tsx",
    "web/app/(modules)/hr/fixtures/mock.ts",
  ]) {
    assert.equal(excluded(file), true, file)
  }
  assert.equal(excluded(app), false)
  console.log("Silent submit return guard: 12 self-tests passed")
} else {
  const found = (await Promise.all(roots.map(scan))).flat()
  if (found.length) {
    console.error(found.sort().join("\n"))
    process.exitCode = 1
  } else {
    console.log("Silent submit return guard passed (module form submit handlers)")
  }
}
