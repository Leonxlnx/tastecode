import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** The documents people and agents work from. docs/handoff/ and dated reports are history. */
const documents = [
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/PROVIDERS.md',
  'docs/RELEASING.md',
  'docs/ROADMAP.md',
  ...execFileSync('git', ['ls-files', 'rules/*.md'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean),
]

const withoutCode = (text) => text.replace(/^ *```[\s\S]*?^ *```/gm, '')

/** Heading anchors as GitHub makes them. */
const anchors = (file) =>
  [...withoutCode(readFileSync(file, 'utf8')).matchAll(/^#+ +(.+)$/gm)].map(([, heading]) =>
    heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replaceAll(' ', '-'),
  )

for (const document of documents) {
  test(`${document} links only to what exists`, () => {
    const text = withoutCode(readFileSync(path.join(root, document), 'utf8'))
    const missing = []
    for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue
      const [target, anchor] = link.split('#')
      const file = target
        ? path.resolve(root, path.dirname(document), decodeURI(target))
        : path.join(root, document)
      if (!existsSync(file)) missing.push(link)
      else if (anchor && file.endsWith('.md') && !anchors(file).includes(anchor)) missing.push(link)
    }
    assert.deepEqual(missing, [])
  })
}

/** pnpm's own commands these documents use; everything else has to be a script of package.json. */
const PNPM_COMMANDS = ['install', 'exec']

test('the documents name only commands that exist', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  const known = [...Object.keys(scripts), ...PNPM_COMMANDS]
  const missing = documents.flatMap((document) =>
    [
      ...readFileSync(path.join(root, document), 'utf8').matchAll(
        /(?:`|^ *|&& )pnpm ([a-z][\w:-]*)/gm,
      ),
    ]
      .map(([, command]) => command)
      .filter((command) => !known.includes(command))
      .map((command) => `${document}: pnpm ${command}`),
  )
  assert.deepEqual(missing, [])
})
