/**
 * Finds the product's earlier name where it is still written out, so a rename leaves nothing
 * behind by accident. product.json holds the name; this script looks for the old one.
 *
 *   node tools/scripts/check-product-name.js           check; exit 1 on a problem
 *   node tools/scripts/check-product-name.js --list    also print every match outside code
 *   node tools/scripts/check-product-name.js --strict  after a rename, fail on those too
 *
 * It searches tracked files (their working-tree text) for the capitalised forms people read:
 * "TasteCode", "Taste Code", "Taste-Code" and the author "Tasteskill Team". The lower-case
 * `tastecode` is an identifier almost everywhere (ids, schemes, folders, URLs) and is left
 * alone. Each match is one of:
 *
 * - mirror: product.json and the lines product-name.js writes from it.
 * - test, docs, comment: reported, and failures only with --strict after a rename.
 * - listed: any other line covered by an entry of product-name-allowlist.json. An `identity`
 *   entry is a value installed copies, stored chats or the release feed rely on: it stays after
 *   a rename. A `kept` entry is text people may read that keeps the earlier name on purpose
 *   for now, until someone decides its wording; its reason names that decision. A `pending`
 *   entry is visible text not yet read from product.json: allowed while the name is still the
 *   earlier one, a failure once product.json names something else.
 * - code: anything else. Always a failure: a name written into code instead of read from
 *   PRODUCT_NAME / PRODUCT_OS_NAME, or a new identity that needs an entry and a reason.
 *
 * An entry that no longer matches anything fails too, so the list cannot rot. Dated records
 * (handoffs, verification logs, history) are never searched: they describe the past.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readProduct } from './product-name.js'

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** The name as it was before any rename: text and what the operating system showed. */
export const LEGACY_NAME = 'TasteCode'
export const LEGACY_OS_NAME = 'Taste Code'

/** The earlier name in every capitalised form people read, and the earlier author line. */
export const LEGACY_PATTERN = /TasteCode|Taste Code|Taste-Code|Tasteskill Team/

/**
 * Dated records and generated files keep the name they were written with; the allowlist
 * names the earlier name in its patterns.
 */
const SKIPPED = [
  'tools/scripts/product-name-allowlist.json',
  'pnpm-lock.yaml',
  'apps/mobile/package-lock.json',
  'HANDOFF.md',
  'docs/HISTORY.md',
  'docs/AUDIT-FIXES.md',
  'docs/CLAUDE-HANDOFF.md',
  'docs/audit-triage-*',
  'docs/handoff/**',
  'docs/verification/**',
  'packages/design-agent/references/**',
]

/** What product-name.js writes from product.json. */
const MIRRORS = [
  { files: 'product.json', pattern: /"(name|osName)": / },
  { files: 'packages/contracts/src/product.ts', pattern: /^export const PRODUCT_(OS_)?NAME = / },
  { files: 'apps/desktop/package.json', pattern: /"(productName|NSMicrophoneUsageDescription)": / },
]

/** `**` any path, `*` within one folder or name, `?` one character. */
export function globToRegExp(glob) {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      source += glob[index + 2] === '/' ? '(?:.*/)?' : '.*'
      index += glob[index + 2] === '/' ? 2 : 1
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

const TEST_FILE =
  /(?:\.test\.|\.test-support\.|\.bench\.|\.profile\.|(?:^|\/)(?:__tests__|fixtures?|test)\/)/
const DOCS_FILE = /\.(?:md|html|txt)$|^docs\/|^[^/.]+$/
/** Also JSX comments (`{/* … *\/}`) and one behind a branch of a conditional (`? // …`). */
const COMMENT_START = /^\s*(?:\/\/|\/\*|\*|#|;|<!--|\{\/\*|[?:]\s*\/\/)/

/**
 * The lines of a file that sit inside a block comment (`/* … *\/`), by a plain line scan.
 * Good enough for this repository's sources: a lone `/*` inside a string would fool it, and
 * the worst outcome is a match counted as a comment instead of code.
 */
function blockCommentLines(text) {
  const inside = new Set()
  let open = false
  text.split('\n').forEach((line, index) => {
    const startedOpen = open
    let rest = line
    for (;;) {
      if (open) {
        const end = rest.indexOf('*/')
        if (end === -1) break
        open = false
        rest = rest.slice(end + 2)
      } else {
        const start = rest.indexOf('/*')
        if (start === -1) break
        open = true
        rest = rest.slice(start + 2)
      }
    }
    if (startedOpen) inside.add(index + 1)
  })
  return inside
}

/** Every tracked line that holds the earlier name, as { file, line, text }. */
export function legacyMatches(root = repositoryRoot) {
  const result = spawnSync(
    'git',
    [
      'grep',
      '-n',
      '-I',
      '-E',
      LEGACY_PATTERN.source,
      '--',
      '.',
      ...SKIPPED.map((glob) => `:(exclude,glob)${glob}`),
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
  )
  if (result.error) throw result.error
  if (result.status !== 0 && result.status !== 1)
    throw new Error(result.stderr || 'git grep failed')
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const first = row.indexOf(':')
      const second = row.indexOf(':', first + 1)
      return {
        file: row.slice(0, first),
        line: Number(row.slice(first + 1, second)),
        text: row.slice(second + 1),
      }
    })
}

export function readAllowlist(root = repositoryRoot) {
  const list = JSON.parse(
    readFileSync(path.join(root, 'tools/scripts/product-name-allowlist.json'), 'utf8'),
  )
  return list.entries.map((entry, index) => {
    if (!['identity', 'kept', 'pending'].includes(entry.kind))
      throw new Error(`allowlist entry ${index + 1}: kind must be identity, kept or pending`)
    if (typeof entry.reason !== 'string' || entry.reason.trim().length < 10)
      throw new Error(`allowlist entry ${index + 1}: say why in "reason"`)
    return {
      ...entry,
      index: index + 1,
      fileTest: globToRegExp(entry.files),
      lineTest: new RegExp(entry.pattern),
    }
  })
}

/** Sorts each match into mirror, test, docs, comment, listed or code. */
export function classify(matches, entries, readText) {
  const commentLines = new Map()
  const inBlockComment = (file, line) => {
    if (!commentLines.has(file)) commentLines.set(file, blockCommentLines(readText(file)))
    return commentLines.get(file).has(line)
  }
  const mirrors = MIRRORS.map((mirror) => ({ ...mirror, fileTest: globToRegExp(mirror.files) }))
  return matches.map((match) => {
    if (
      mirrors.some((mirror) => mirror.fileTest.test(match.file) && mirror.pattern.test(match.text))
    )
      return { ...match, kind: 'mirror' }
    if (TEST_FILE.test(match.file)) return { ...match, kind: 'test' }
    if (DOCS_FILE.test(match.file)) return { ...match, kind: 'docs' }
    if (COMMENT_START.test(match.text) || inBlockComment(match.file, match.line))
      return { ...match, kind: 'comment' }
    // Entries cover code only: what runs, ships or is read by a program.
    const entry = entries.find(
      (candidate) => candidate.fileTest.test(match.file) && candidate.lineTest.test(match.text),
    )
    return entry ? { ...match, kind: 'listed', entry } : { ...match, kind: 'code' }
  })
}

/**
 * What is wrong, given the classified matches: { problems: string[], renamed: boolean }.
 * `renamed` is whether product.json names something other than the earlier name.
 */
export function evaluate(classified, entries, product, { strict = false } = {}) {
  const renamed = product.name !== LEGACY_NAME || product.osName !== LEGACY_OS_NAME
  const problems = []
  const where = (match) => `${match.file}:${match.line}: ${match.text.trim().slice(0, 160)}`
  for (const match of classified) {
    if (match.kind === 'code')
      problems.push(
        `${where(match)}\n    read the name from PRODUCT_NAME / PRODUCT_OS_NAME, or list it with a reason`,
      )
    else if (renamed && match.kind === 'listed' && match.entry.kind === 'pending')
      problems.push(`${where(match)}\n    still the earlier name: ${match.entry.reason}`)
    else if (renamed && strict && ['comment', 'test', 'docs'].includes(match.kind))
      problems.push(`${where(match)}\n    ${match.kind} still names the earlier product`)
  }
  for (const entry of entries) {
    if (!classified.some((match) => match.entry === entry))
      problems.push(
        `allowlist entry ${entry.index} (${entry.files} /${entry.pattern}/) matches nothing: remove it`,
      )
  }
  return { problems, renamed }
}

export function checkProductName(root = repositoryRoot, options = {}) {
  const entries = readAllowlist(root)
  const classified = classify(legacyMatches(root), entries, (file) =>
    readFileSync(path.join(root, file), 'utf8'),
  )
  return { classified, ...evaluate(classified, entries, readProduct(root), options) }
}

function main(args) {
  const strict = args.includes('--strict')
  const { classified, problems, renamed } = checkProductName(repositoryRoot, { strict })
  const count = (kind) => classified.filter((match) => match.kind === kind).length
  const listed = (kind) =>
    classified.filter((m) => m.kind === 'listed' && m.entry.kind === kind).length
  console.log(
    `Earlier name "${LEGACY_NAME}" / "${LEGACY_OS_NAME}": ${classified.length} lines. ` +
      `identity ${listed('identity')}, kept ${listed('kept')}, pending ${listed('pending')}, ` +
      `mirror ${count('mirror')}, code ${count('code')}, comment ${count('comment')}, ` +
      `test ${count('test')}, docs ${count('docs')}.` +
      (renamed ? '' : ' product.json still holds that name, so pending text is allowed.'),
  )
  if (args.includes('--list')) {
    for (const kind of ['comment', 'test', 'docs']) {
      for (const match of classified.filter((candidate) => candidate.kind === kind))
        console.log(`${kind}\t${match.file}:${match.line}: ${match.text.trim().slice(0, 160)}`)
    }
  }
  for (const problem of problems) console.error(problem)
  return problems.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2))
}
