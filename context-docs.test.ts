// Tests for scripts/check-context-docs.ts (ccsc-gmt3.5): fixtures are in-memory strings.

import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  citedSymbols,
  declaredNames,
  missingCitations,
  run,
  sourceFiles,
} from './scripts/check-context-docs.ts'

const roots: string[] = []
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

/** A throwaway repo layout: { 'path/in/repo': contents }. */
function fixtureRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ccsc-context-docs-'))
  roots.push(root)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  return root
}

describe('citedSymbols', () => {
  test('treats calls, mixed-case names and constants as citations', () => {
    expect(
      citedSymbols('Use `gate()` before `SessionSupervisor` and `PERMISSION_REPLY_RE`.'),
    ).toEqual(['gate', 'SessionSupervisor', 'PERMISSION_REPLY_RE'])
  })

  test('ignores lowercase words, paths, commands and dotted or spaced tokens', () => {
    const text =
      'Files `access.json`, `sessions/`, run `bun test server.test.ts`, mode `compact`, `lib.gate()`.'
    expect(citedSymbols(text)).toEqual([])
  })

  test('reads every citation on a line and across lines', () => {
    expect(citedSymbols('`aB` and `cD()`\n`EF`')).toEqual(['aB', 'cD', 'EF'])
  })
})

describe('declaredNames', () => {
  test('collects functions, classes, members, interfaces, types, enums and variables', () => {
    const src = `
      export function topFn() {}
      class Box { field = 1; method() {} }
      interface Shape { size: number; area(): number }
      type Alias = string
      enum Mode { A }
      const CONST_RE = /x/
      function outer() { const innerVar = 1; return innerVar }
    `
    const names = declaredNames('fixture.ts', src)
    for (const n of [
      'topFn',
      'Box',
      'field',
      'method',
      'Shape',
      'size',
      'area',
      'Alias',
      'Mode',
      'CONST_RE',
      'outer',
      'innerVar',
    ]) {
      expect(names.has(n)).toBe(true)
    }
  })

  test('does not invent names from calls or string contents', () => {
    const names = declaredNames('fixture.ts', "callSomething(); const s = 'notDeclared()'")
    expect(names.has('callSomething')).toBe(false)
    expect(names.has('notDeclared')).toBe(false)
    expect(names.has('s')).toBe(true)
  })
})

describe('missingCitations', () => {
  test('reports each citation whose symbol is not declared, with its document', () => {
    const docs = [
      { path: 'a.md', text: '`present()` and `GoneType`' },
      { path: 'b.md', text: '`renamedFn()`' },
    ]
    expect(missingCitations(docs, new Set(['present']))).toEqual([
      { doc: 'a.md', symbol: 'GoneType' },
      { doc: 'b.md', symbol: 'renamedFn' },
    ])
  })

  test('returns nothing when every citation resolves', () => {
    expect(missingCitations([{ path: 'a.md', text: '`present()`' }], new Set(['present']))).toEqual(
      [],
    )
  })
})

describe('sourceFiles', () => {
  test('lists root and scripts/ production TypeScript and skips tests, features/, declarations and other files', () => {
    const root = fixtureRepo({
      'lib.ts': '',
      'types.d.ts': '',
      'README.md': '',
      'features/steps/gate.ts': '',
      'scripts/tool.ts': '',
      'scripts/build.mjs': '',
      'server.test.ts': '',
      'other/ignored.ts': '',
    })
    expect(sourceFiles(root).sort()).toEqual(['lib.ts', 'scripts/tool.ts'])
  })

  test('tolerates a repo without features/ or scripts/', () => {
    expect(sourceFiles(fixtureRepo({ 'only.ts': '' }))).toEqual(['only.ts'])
  })
})

describe('run', () => {
  test('passes when every note cites declared symbols', () => {
    const root = fixtureRepo({
      'lib.ts': 'export function gate() {}',
      'scripts/tool.ts': 'export class Tool {}',
      'notes/a.md': '`gate()` then `Tool`',
    })
    const result = run(root, 'notes')
    expect(result.exitCode).toBe(0)
    expect(result.errors).toEqual([])
    expect(result.summary).toBe('check-context-docs: 1 notes, 2 symbol citations, 0 missing')
  })

  test('fails and names the note when a cited symbol was renamed away', () => {
    const root = fixtureRepo({
      'lib.ts': 'export function gateRenamed() {}',
      'notes/a.md': 'Call `gate()`.',
    })
    const result = run(root, 'notes')
    expect(result.exitCode).toBe(1)
    expect(result.errors).toEqual([
      'notes/a.md: `gate` is not declared in any production TypeScript file (root or scripts/, tests excluded)',
    ])
  })

  test('a test file declaring the same name does not hide a renamed production symbol', () => {
    const root = fixtureRepo({
      'server.ts': 'export const ReplyInputRenamed = {}',
      'server.test.ts': 'const ReplyInput = {}',
      'notes/a.md': 'Validated by `ReplyInput`.',
    })
    const result = run(root, 'notes')
    expect(result.exitCode).toBe(1)
    expect(result.errors).toHaveLength(1)
  })

  test('fails when there are no notes to check', () => {
    const root = fixtureRepo({ 'lib.ts': '', 'notes/readme.txt': '' })
    expect(run(root, 'notes').exitCode).toBe(1)
  })
})
