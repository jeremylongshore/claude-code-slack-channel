// Fails when a module context note cites a symbol that no longer exists (ccsc-gmt3.5).
//
// The notes in 000-docs/context/ cite code by symbol, never by line number, so a
// rename or deletion has to show up somewhere. A backticked token is treated as a
// symbol citation when it is a bare identifier that either ends in `()` or contains
// an uppercase letter (`assertSendable()`, `SessionSupervisor`, `PERMISSION_REPLY_RE`).
// Lowercase words, paths, commands and anything with a dot, slash or space are prose.
//
// Usage: bun scripts/check-context-docs.ts [docs-dir]   (default 000-docs/context)

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const CITATION_RE = /`([^`\n]+)`/g
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*(\(\))?$/

/** Backticked tokens in `text` that the rules above treat as symbol citations. */
export function citedSymbols(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(CITATION_RE)) {
    const token = m[1] as string
    if (!IDENTIFIER_RE.test(token)) continue
    const isCall = token.endsWith('()')
    if (!isCall && !/[A-Z]/.test(token)) continue
    out.push(isCall ? token.slice(0, -2) : token)
  }
  return out
}

/** Every declared name in one TypeScript source: top-level and nested declarations, class and interface members. */
export function declaredNames(fileName: string, source: string): Set<string> {
  const names = new Set<string>()
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const visit = (node: ts.Node): void => {
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isMethodSignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text)
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) names.add(node.name.text)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

export interface MissingCitation {
  doc: string
  symbol: string
}

/** Citations in `docs` whose symbol is not in `declared`, in document order. */
export function missingCitations(
  docs: { path: string; text: string }[],
  declared: Set<string>,
): MissingCitation[] {
  const missing: MissingCitation[] = []
  for (const doc of docs) {
    for (const symbol of citedSymbols(doc.text)) {
      if (!declared.has(symbol)) missing.push({ doc: doc.path, symbol })
    }
  }
  return missing
}

const isSource = (f: string): boolean =>
  f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.endsWith('.test.ts')

/**
 * Production TypeScript the notes may cite: root `*.ts` and every `*.ts` under `scripts/`, relative to
 * `root`. Test files and the Gherkin glue under `features/` are left out on purpose: a test that
 * declares its own copy of a name (server.test.ts has its own `ReplyInput`) must not keep a citation
 * of a renamed production symbol passing.
 */
export function sourceFiles(root: string): string[] {
  const files = readdirSync(root).filter(isSource)
  for (const dir of ['scripts']) {
    if (!existsSync(join(root, dir))) continue
    for (const entry of readdirSync(join(root, dir), { recursive: true }) as string[]) {
      if (isSource(entry)) files.push(join(dir, entry))
    }
  }
  return files
}

/** Check every note in `docsDir` against the declarations under `root`. Exit code 1 on a missing symbol or no notes. */
export function run(
  root: string,
  docsDir: string,
): { exitCode: number; errors: string[]; summary: string } {
  const declared = new Set<string>()
  for (const f of sourceFiles(root)) {
    for (const name of declaredNames(f, readFileSync(join(root, f), 'utf8'))) declared.add(name)
  }
  const dir = join(root, docsDir)
  const docs = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ path: join(docsDir, f), text: readFileSync(join(dir, f), 'utf8') }))
  const missing = missingCitations(docs, declared)
  const errors = missing.map(
    (m) =>
      `${m.doc}: \`${m.symbol}\` is not declared in any production TypeScript file (root or scripts/, tests excluded)`,
  )
  const cited = docs.reduce((n, d) => n + citedSymbols(d.text).length, 0)
  const summary = `check-context-docs: ${docs.length} notes, ${cited} symbol citations, ${missing.length} missing`
  return { exitCode: missing.length === 0 && docs.length > 0 ? 0 : 1, errors, summary }
}

if (import.meta.main) {
  const result = run('.', process.argv[2] ?? '000-docs/context')
  for (const e of result.errors) console.error(e)
  console.log(result.summary)
  process.exit(result.exitCode)
}
