import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { carryClaudeSession, claudeProjectFolder } from './session-copy.js'
import { readClaudeUsageHistory } from './usage-history.js'

const SOURCE = 'dd489c1a-1b5d-4392-b663-d5525ee8196f'
const COPY = '9628ea7a-1922-4f86-a6a1-a11beeee1e98'
const PLAN = 'plan-how-to-add-snuggly-pnueli'

const dirs: string[] = []
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-claude-files-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function save(root: string, file: string, text: string, writtenAt?: number): string {
  const target = path.join(root, ...file.split('/'))
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, text)
  if (writtenAt !== undefined) utimesSync(target, writtenAt, writtenAt)
  return target
}

const answer = (extra: object) =>
  `${JSON.stringify({
    type: 'assistant',
    uuid: 'a1',
    timestamp: '2026-11-01T10:00:00.000Z',
    message: { id: 'm1', model: 'claude-opus-5', usage: { input_tokens: 1, output_tokens: 2 } },
    sessionId: SOURCE,
    ...extra,
  })}\n`

/** A config folder with a session, what Claude Code keeps for it, and what is not the session's. */
function account(slug = PLAN) {
  const root = folder()
  const session = `projects/-elsewhere/${SOURCE}`
  save(root, `${session}.jsonl`, answer({ slug }))
  save(root, `${session}/subagents/agent-7f.jsonl`, answer({ agentId: '7f', isSidechain: true }))
  save(root, `${session}/subagents/agent-7f.meta.json`, '{"agentType":"Explore"}')
  save(root, `${session}/subagents/workflows/run-1/agent-8a.jsonl`, answer({ agentId: '8a' }))
  save(root, `${session}/tool-results/big.txt`, 'large output')
  save(root, `tasks/${SOURCE}/1.json`, '{"id":"1","subject":"Write the parser"}')
  save(root, `tasks/${SOURCE}/.highwatermark`, '1')
  save(root, `tasks/${SOURCE}/.lock`, '')
  save(root, `plans/${PLAN}.md`, '# The plan', 1_790_000_000)
  save(root, `plans/${PLAN}-agent-7f.md`, "# The helper's plan")
  save(root, 'plans/someone-elses.md', '# Another plan')
  save(root, '.credentials.json', '{"secret":true}')
  save(root, 'settings.json', '{"env":{}}')
  return root
}

const everyFile = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort()

describe('what a carried Claude Code session takes along', () => {
  it("brings the session's tasks, plan and helpers, and nothing of the account", async () => {
    const from = account()
    const before = everyFile(from)
    const to = folder()
    const cwd = folder()

    await carryClaudeSession(SOURCE, from, { configDir: to, sessionId: COPY, cwd })

    const session = `projects/${claudeProjectFolder(cwd)}/${COPY}`
    expect(everyFile(to)).toEqual(
      [
        `${session}.jsonl`,
        `${session}/subagents/agent-7f.jsonl`,
        `${session}/subagents/agent-7f.meta.json`,
        `${session}/subagents/workflows/run-1/agent-8a.jsonl`,
        `tasks/${COPY}/1.json`,
        `tasks/${COPY}/.highwatermark`,
        `plans/${PLAN}.md`,
        `plans/${PLAN}-agent-7f.md`,
      ].sort(),
    )
    const helper = path.join(to, ...`${session}/subagents/agent-7f.jsonl`.split('/'))
    expect(JSON.parse(readFileSync(helper, 'utf8'))).toMatchObject({
      sessionId: COPY,
      agentId: '7f',
    })
    // Its usage stays with the session it ran in.
    expect(await readClaudeUsageHistory(helper)).toEqual([])
    expect(everyFile(from)).toEqual(before)
  })

  it('takes everything back when the copy could not be opened', async () => {
    const from = account()
    const to = folder()
    const older = save(to, `plans/${PLAN}.md`, '# An earlier plan', 1_780_000_000)
    const cwd = folder()

    const carried = await carryClaudeSession(SOURCE, from, { configDir: to, sessionId: COPY, cwd })
    expect(readFileSync(older, 'utf8')).toBe('# The plan')
    await carried!.remove()

    expect(everyFile(to)).toEqual([`plans/${PLAN}.md`])
    expect(readFileSync(older, 'utf8')).toBe('# An earlier plan')
  })

  it('keeps a plan that was written later in the other folder', async () => {
    const from = account()
    const to = folder()
    const later = save(to, `plans/${PLAN}.md`, '# Went on here', 1_795_000_000)

    const target = { configDir: to, sessionId: COPY, cwd: folder() }
    const carried = await carryClaudeSession(SOURCE, from, target)
    expect(readFileSync(later, 'utf8')).toBe('# Went on here')
    await carried!.remove()
    expect(readFileSync(later, 'utf8')).toBe('# Went on here')
  })

  it.each(['../settings', '..\\settings', 'plans/../../settings', ''])(
    'copies no file a transcript names outside the plans: %j',
    async (slug) => {
      const to = folder()
      await carryClaudeSession(SOURCE, account(slug), {
        configDir: to,
        sessionId: COPY,
        cwd: folder(),
      })
      expect(existsSync(path.join(to, 'plans'))).toBe(false)
      expect(everyFile(to).filter((file) => file.includes('settings'))).toEqual([])
    },
  )

  it('moves the conversation when nothing beside it can be brought', async () => {
    const from = account()
    const to = folder()
    // Files where the folders would go: none of them can be made.
    save(to, 'tasks', '')
    save(to, 'plans', '')
    const cwd = folder()
    save(to, `projects/${claudeProjectFolder(cwd)}/${COPY}`, '')

    const carried = await carryClaudeSession(SOURCE, from, { configDir: to, sessionId: COPY, cwd })

    expect(carried).toBeDefined()
    const project = path.join(to, 'projects', claudeProjectFolder(cwd)!)
    expect(readFileSync(path.join(project, `${COPY}.jsonl`), 'utf8')).toContain(COPY)
  })
})
