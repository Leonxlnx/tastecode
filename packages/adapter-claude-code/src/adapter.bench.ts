import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, bench, describe } from 'vitest'
import { ClaudeCodeAdapter } from './adapter.js'
import type { ClaudeQueryFactory } from './sdk-runtime.js'

// A chat whose Claude process was let go resumes on its next prompt, and the resume reads
// the task list back from the session's transcript before the CLI starts. This is what that
// costs for a 45 MB transcript; on one busy machine one transcript in ten was 40 MB or more.
// Run with `pnpm --filter @harness/adapter-claude-code exec vitest bench src/adapter.bench.ts`.

const OPTIONS = { iterations: 20, time: 0, warmupIterations: 3, warmupTime: 0 }
const SESSION = '55555555-5555-4555-8555-555555555555'
const EXCHANGES = 8_000

/** A prompt, an answer, a file read and its result, as Claude Code saves them. */
function exchange(index: number): string[] {
  const base = { sessionId: SESSION, cwd: '/repo', timestamp: '2026-12-01T10:00:00.000Z' }
  const id = `toolu_01${String(index).padStart(22, '0')}`
  return [
    { ...base, type: 'user', message: { role: 'user', content: `Fix test ${index}.` } },
    {
      ...base,
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Looking. '.repeat(160) }] },
    },
    {
      ...base,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id, name: 'Read', input: { file_path: `/repo/${index}.ts` } },
        ],
      },
    },
    {
      ...base,
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: 'const x = 1\n'.repeat(250) }],
      },
      toolUseResult: { type: 'text' },
    },
  ].map((row) => JSON.stringify(row))
}

function taskCreate(id: string, taskId: string, subject: string): string[] {
  return [
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'TaskCreate', input: { subject } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
      toolUseResult: { task: { id: taskId, subject } },
    }),
  ]
}

const configDir = mkdtempSync(path.join(os.tmpdir(), 'harness-claude-bench-'))
const project = path.join(configDir, 'projects', '-repo')
mkdirSync(project, { recursive: true })
writeFileSync(
  path.join(project, `${SESSION}.jsonl`),
  [
    ...taskCreate('toolu_task_1', '1', 'Write the note'),
    ...Array.from({ length: EXCHANGES }, (_, index) => exchange(index)).flat(),
    ...taskCreate('toolu_task_2', '2', 'Check the note'),
  ].join('\n') + '\n',
)
afterAll(() => rmSync(configDir, { recursive: true, force: true }))

/** A runtime that starts at once and never answers. */
const createQuery: ClaudeQueryFactory = () => {
  let finish: ((result: IteratorResult<never>) => void) | undefined
  return {
    close: () => finish?.({ value: undefined, done: true }),
    interrupt: async () => undefined,
    setModel: async () => undefined,
    setPermissionMode: async () => undefined,
    supportedModels: async () => [],
    supportedCommands: async () => [],
    mcpServerStatus: async () => [],
    setMcpServers: async () => ({ added: [], removed: [], errors: {} }),
    initializationResult: async () => ({}),
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<never>>((resolve) => (finish = resolve)),
    }),
  } as never
}

describe('resuming a Claude session', () => {
  bench(
    `${EXCHANGES * 4 + 4} transcript rows`,
    async () => {
      const adapter = new ClaudeCodeAdapter({
        createQuery,
        environment: { CLAUDE_CONFIG_DIR: configDir },
      })
      await adapter.resumeThread(`claude-${SESSION}`, '/repo')
      await adapter.dispose()
    },
    OPTIONS,
  )
})
