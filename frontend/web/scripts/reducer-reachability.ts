import * as path from 'node:path'
import ts from 'typescript'

type Binding = {
  source: string
  name: string
  reducers: Set<string>
  forwards: Set<number>
  dependencies: Set<Binding>
}

type Index = Map<string, Set<string>>

const transports = new Set([
  'stdbBffCommandPost',
  'dispatchNamedOperation',
  'useAccountingCallMutation',
  'useStdb',
  'useStdbReducer',
  'useStdbCallMutation',
  'useStdbReducerWithInvalidation',
  'stdbBrowserCommand',
  'stdbBrowserCompatCall',
])

function add(index: Index, reducer: string, value: string) {
  const values = index.get(reducer) ?? new Set<string>()
  values.add(value)
  index.set(reducer, values)
}

/**
 * Resolve workspace imports and re-exports without loading external declarations.
 * A generated name list, import, mock, or test alone cannot count as a UI caller.
 */
export function reducerReachability(root: string, files: string[]) {
  const sources = files.filter(
    (file) =>
      !/(?:^|\/)(?:__tests__|fixtures|tests|generated|scripts|node_modules)\//.test(
        path.relative(root, file),
      ) && !/\.(?:d|spec|test|stories)\.tsx?$/.test(file),
  )
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    jsx: ts.JsxEmit.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    types: [],
    noLib: true,
    baseUrl: path.join(root, 'frontend'),
    paths: {
      '@/*': ['web/*'],
      '@/components/ui/*': ['packages/ui/src/components/*'],
      '@/components/*': ['web/components/*', 'packages/ui/src/*'],
      '@/lib/*': ['web/lib/*', 'packages/ui/src/lib/*'],
      '@/hooks/*': ['web/hooks/*', 'packages/ui/src/hooks/*'],
      '@lumiere/query-hooks/hooks/crm': ['packages/query-hooks/src/hooks/crm-public'],
      ...Object.fromEntries(
        ['query-hooks', 'stdb', 'ui'].flatMap((pkg) => [
          ['@lumiere/' + pkg, ['packages/' + pkg + '/src/index']],
          ['@lumiere/' + pkg + '/*', ['packages/' + pkg + '/src/*']],
        ]),
      ),
    },
  }
  const host = ts.createCompilerHost(options)
  const allowed = new Set(sources)
  host.fileExists = (file) => allowed.has(file)
  const program = ts.createProgram(sources, options, host)
  const checker = program.getTypeChecker()
  const entries = new Set<Binding>()
  const definitions = new Map<ts.Declaration, Binding>()
  const aliases = (symbol: ts.Symbol | undefined) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  function declaration(id: ts.Identifier) {
    const symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id)
    return aliases(symbol)?.valueDeclaration
  }

  function isTransport(id: ts.Identifier) {
    if (transports.has(id.text)) return true
    // The reviewed action catalog imports the command builder under a short
    // local name. Resolve that binding, including shadowing, rather than
    // treating every unrelated function named "command" as a dispatch.
    const binding = checker.getSymbolAtLocation(id)?.declarations?.[0]
    if (!binding || !ts.isImportSpecifier(binding) || binding.isTypeOnly ||
        binding.parent.parent.isTypeOnly || binding.propertyName?.text !== 'stdbBffCommandPost') return false
    const source = binding.parent.parent.parent.moduleSpecifier
    return ts.isStringLiteral(source) && source.text === '@lumiere/stdb/commands'
  }

  for (const file of program.getSourceFiles()) {
    const source = path.relative(root, file.fileName).split(path.sep).join('/')
    const register = (node: ts.Declaration, name: string) =>
      definitions.set(node, {
        source,
        name,
        reducers: new Set(),
        forwards: new Set(),
        dependencies: new Set(),
      })
    for (const node of file.statements) {
      if (ts.isFunctionDeclaration(node) && node.body) register(node, node.name?.text ?? 'default')
      if (ts.isVariableStatement(node))
        for (const value of node.declarationList.declarations) {
          if (ts.isIdentifier(value.name) && value.initializer) register(value, value.name.text)
        }
      if (ts.isExportAssignment(node)) register(node, 'default')
    }
    if (/^frontend\/web\/app\/(?:.*\/)?(?:layout|page)\.tsx?$/.test(source)) {
      const module = checker.getSymbolAtLocation(file)
      const exported = module && checker.getExportsOfModule(module).find((s) => s.name === 'default')
      const target = aliases(exported)?.valueDeclaration
      const entry = target && definitions.get(target)
      if (entry) entries.add(entry)
    }
  }

  // Follow literal and conditional command choices, including immutable local aliases.
  // Never infer an action from type annotations or unrelated string constants.
  function values(node: ts.Expression | undefined, depth = 0): string[] {
    if (!node || depth > 5) return []
    if (ts.isStringLiteralLike(node)) return [node.text]
    if (ts.isConditionalExpression(node))
      return [...values(node.whenTrue, depth + 1), ...values(node.whenFalse, depth + 1)]
    if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))
      return values(node.expression, depth + 1)
    if (ts.isIdentifier(node)) {
      const decl = declaration(node)
      if (decl && ts.isVariableDeclaration(decl) && decl.parent.flags & ts.NodeFlags.Const) {
        return values(decl.initializer, depth + 1)
      }
    }
    return []
  }

  // The SDK exposes many operations through the same factory. Match the precise
  // method path to the command in its implementation, never every factory use.
  const sdkOperations = new Map<string, string>()
  const sdkFile = program.getSourceFile(path.join(root, 'frontend/packages/stdb/src/sdk.ts'))
  function sdkMethod(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'execute' &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const keys: string[] = []
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (
          (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) &&
          ts.isIdentifier(parent.name)
        ) {
          keys.unshift(parent.name.text)
        }
        if (ts.isFunctionDeclaration(parent) && parent.name?.text === 'createStdbSdk' && keys.length) {
          sdkOperations.set(keys.join('.'), node.arguments[0].text)
          break
        }
      }
    }
    ts.forEachChild(node, sdkMethod)
  }
  if (sdkFile) sdkMethod(sdkFile)
  function sdkOperation(expression: ts.PropertyAccessExpression) {
    const keys: string[] = []
    let current: ts.Expression = expression
    while (ts.isPropertyAccessExpression(current)) {
      keys.unshift(current.name.text)
      current = current.expression
      if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression))
        current = current.expression
    }
    const reducer = sdkOperations.get(keys.join('.'))
    if (!reducer || !ts.isIdentifier(current)) return
    const variable = declaration(current)
    const call = variable && ts.isVariableDeclaration(variable) && variable.initializer
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return
    const factory = declaration(call.expression)
    if (
      factory &&
      factory.getSourceFile() === sdkFile &&
      ts.isFunctionDeclaration(factory) &&
      factory.name?.text === 'createStdbSdk'
    )
      return reducer
  }

  // Next lazy components may select a single named export. Loading a module does
  // not make the other exports reachable.
  function lazyTarget(call: ts.CallExpression) {
    const module = call.arguments[0] && checker.getSymbolAtLocation(call.arguments[0])
    if (!module) return
    const then = call.parent
    let name = 'default'
    if (ts.isPropertyAccessExpression(then)) {
      if (then.name.text !== 'then' || !ts.isCallExpression(then.parent)) return
      const select = then.parent.arguments[0]
      if (!select || !ts.isArrowFunction(select) || !ts.isPropertyAccessExpression(select.body)) return
      const param = select.parameters[0]?.name
      if (
        !param ||
        !ts.isIdentifier(param) ||
        !ts.isIdentifier(select.body.expression) ||
        select.body.expression.text !== param.text
      )
        return
      name = select.body.name.text
    }
    const decl = aliases(
      checker.getExportsOfModule(module).find((symbol) => symbol.name === name),
    )?.valueDeclaration
    return decl && definitions.get(decl)
  }

  const calls: { caller: Binding; target: Binding; args: ts.NodeArray<ts.Expression> }[] = []
  for (const [node, binding] of definitions) {
    const visit = (part: ts.Node) => {
      if (ts.isTypeNode(part)) return
      if (ts.isCallExpression(part) && part.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const lazy = lazyTarget(part)
        if (lazy) binding.dependencies.add(lazy)
      }
      if (ts.isCallExpression(part) && ts.isPropertyAccessExpression(part.expression)) {
        const reducer = sdkOperation(part.expression)
        if (reducer) binding.reducers.add(reducer)
        // A permission-filtered array of command builders is a dependency
        // of the mounted picker, unlike an incidental property such as length.
        const receiver = part.expression.expression
        if (part.expression.name.text === 'filter' && ts.isIdentifier(receiver)) {
          const decl = declaration(receiver)
          if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isArrayLiteralExpression(decl.initializer)) {
            const catalog = definitions.get(decl)
            if (catalog) binding.dependencies.add(catalog)
          }
        }
      }
      if (ts.isCallExpression(part) && ts.isIdentifier(part.expression)) {
        const name = part.expression.text
        const first = part.arguments[0]
        if (isTransport(part.expression)) {
          for (const value of values(first)) binding.reducers.add(value)
          if (first && ts.isIdentifier(first)) {
            const param = declaration(first)
            if (param && ts.isParameter(param) && param.parent === node && ts.isFunctionDeclaration(node)) {
              binding.forwards.add(node.parameters.indexOf(param))
            }
          }
        } else if (name === 'apiFetch' || name === 'fetch') {
          // The scoped Sales POST dispatches one reducer. The longer receipt URLs only read.
          const options = part.arguments[1]
          if (
            first && ts.isTemplateExpression(first) &&
            first.head.text === '/api/accounting/reviewed-sales/' &&
            first.templateSpans.length === 2 &&
            first.templateSpans[0].literal.text === '/' && first.templateSpans[1].literal.text === '' &&
            options && ts.isObjectLiteralExpression(options) &&
            options.properties.some(prop => ts.isPropertyAssignment(prop) &&
              ts.isIdentifier(prop.name) && prop.name.text === 'method' &&
              ts.isStringLiteralLike(prop.initializer) && prop.initializer.text === 'POST')
          ) binding.reducers.add('execute_reviewed_sale_step')
          for (const url of values(first)) {
            const hit = /^\/api\/(?:operations\/erp\.|compat\/reducer\/|call\/)([a-z_][a-z0-9_]*)$/.exec(url)
            if (hit) binding.reducers.add(hit[1])
          }
        } else {
          const decl = declaration(part.expression)
          const target = decl && definitions.get(decl)
          if (target) calls.push({ caller: binding, target, args: part.arguments })
        }
      }
      if (ts.isIdentifier(part) && !ts.isPropertyAccessExpression(part.parent)) {
        const decl = declaration(part)
        const dependency = decl && definitions.get(decl)
        // Hooks must be called. Other functions may be passed as callbacks or mounted via JSX.
        if (
          dependency &&
          dependency !== binding &&
          (!/^use[A-Z]/.test(dependency.name) ||
            (ts.isCallExpression(part.parent) && part.parent.expression === part))
        ) {
          binding.dependencies.add(dependency)
        }
      }
      ts.forEachChild(part, visit)
    }
    visit(node)
  }
  for (const { caller, target, args } of calls) {
    for (const index of target.forwards) for (const value of values(args[index])) caller.reducers.add(value)
  }

  // Carry actual dispatches back to each calling hook and the nearest mounted UI function.
  const mounted = new Set(entries)
  for (const binding of mounted) for (const child of binding.dependencies) mounted.add(child)
  const parents = new Map<Binding, Set<Binding>>()
  for (const parent of definitions.values())
    for (const child of parent.dependencies) {
      const set = parents.get(child) ?? new Set()
      set.add(parent)
      parents.set(child, set)
    }
  const hooks: Index = new Map()
  const uiCallers: Index = new Map()
  for (const origin of definitions.values()) {
    if (!origin.reducers.size) continue
    const queue = new Set([origin])
    for (const caller of queue) {
      if (/^use[A-Z]/.test(caller.name)) {
        for (const reducer of origin.reducers) add(hooks, reducer, caller.source + '#' + caller.name)
      }
      if (mounted.has(caller) && /^frontend\/(?:web|packages\/ui)\//.test(caller.source)) {
        for (const reducer of origin.reducers) add(uiCallers, reducer, caller.source)
        continue
      }
      for (const parent of parents.get(caller) ?? []) queue.add(parent)
    }
  }
  function mountedBy(source: string, action: string, caller: string) {
    return Array.from(mounted).some(
      (binding) =>
        binding.source === source &&
        binding.name === action &&
        Array.from(parents.get(binding) ?? []).some(
          (parent) => mounted.has(parent) && parent.source === caller,
        ),
    )
  }
  return { hooks, uiCallers, mountedBy }
}
