import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@yolren/contracts'
import { chatMarkdown, inlineCode } from './copy-markdown'

const CWD = 'C:\\work\\app'

const items: ChatItem[] = [
  {
    id: 'u1',
    kind: 'user',
    at: 1,
    parts: [{ text: 'Fix the login test.\n' }, { file: 'notes.md' }],
  },
  { id: 'th', kind: 'thinking', ms: 900 },
  {
    id: 'r1',
    kind: 'tool',
    tool: 'read',
    name: 'Read',
    title: 'login.test.ts',
    state: 'done',
    output: 'SECRET OUTPUT',
  },
  { id: 'r2', kind: 'tool', tool: 'read', name: 'Read', title: 'login.ts', state: 'done' },
  {
    id: 'c1',
    kind: 'tool',
    tool: 'run',
    name: 'Bash',
    title: 'Run',
    detail: 'pnpm test …',
    full: 'pnpm test\n--watch=false',
    state: 'failed',
  },
  {
    id: 'e1',
    kind: 'tool',
    tool: 'edit',
    name: 'Edit',
    title: 'login.ts',
    state: 'done',
    file: { path: 'C:\\work\\app\\src\\login.ts', added: 3, removed: 1 },
  },
  {
    id: 'h1',
    kind: 'tool',
    tool: 'agent',
    name: 'Task',
    title: 'Explore',
    state: 'done',
    helper: { item: 'h1', task: 'Find the token refresh', state: 'done', at: 1 },
  },
  { id: 'h1-c', kind: 'tool', tool: 'run', name: 'Bash', title: 'ls', state: 'done', parent: 'h1' },
  { id: 'a1', kind: 'text', text: '\n\nFixed it:\n\n```ts\nconst a = 1\n\n\nconst b = 2\n```\n\n' },
  {
    id: 't1',
    kind: 'turn',
    state: 'done',
    ms: 72_000,
    files: [
      { path: 'C:\\work\\app\\src\\login.ts', added: 3, removed: 1 },
      { path: 'C:\\work\\app\\src\\new.ts', added: 10, removed: 0, created: true },
    ],
    point: 'p1',
  },
  { id: 'n1', kind: 'notice', text: 'Switched to the Work account.' },
  { id: 'u2', kind: 'user', at: 2, parts: [{ text: 'Now push it.' }] },
  {
    id: 'q1',
    kind: 'question',
    questions: [{ question: 'Which remote?', multi: false, options: [{ label: 'origin' }] }],
    state: 'answered',
    answers: { 'Which remote?': 'origin' },
  },
  {
    id: 't2',
    kind: 'turn',
    state: 'failed',
    ms: 400,
    files: [],
    error: 'You have hit your limit.',
  },
  { id: 'u3', kind: 'user', at: 3, parts: [{ text: 'And tag it.' }], queued: true },
]

describe('chatMarkdown', () => {
  it('says so when the start of the chat could not be read', () => {
    const about = { title: 'Login test', agent: 'Claude Code', cwd: CWD }
    expect(chatMarkdown({ ...about, partial: true }, items)).toContain(
      '*The start of this chat is missing: it could not be read.*',
    )
    expect(chatMarkdown(about, items)).not.toContain('is missing')
  })

  it('says when a question went unanswered and the agent went on', () => {
    const letGo = items.map((item) =>
      item.kind === 'question'
        ? { ...item, answers: {}, letGo: { by: 'wait' as const, minutes: 5 } }
        : item,
    )
    expect(chatMarkdown({ title: 'Login test', agent: 'Claude Code', cwd: CWD }, letGo)).toContain(
      '**Answer:** No answer in 5 min, so the agent went on by itself',
    )
  })

  it('writes the conversation with each turn’s steps, leaving thinking, output and ids out', () => {
    const text = chatMarkdown(
      { title: 'Login test', agent: 'Claude Code', model: 'Opus', cwd: CWD },
      items,
    )
    expect(text).toBe(
      [
        '# Login test',
        'Claude Code · Opus · `C:\\work\\app`',
        '## You',
        'Fix the login test.\n[file: notes.md]',
        '## Claude Code',
        'Fixed it:\n\n```ts\nconst a = 1\n\n\nconst b = 2\n```',
        [
          '**Steps** (5, 1 min 12 s)',
          '',
          '- Ran `pnpm test …` (failed)',
          '- Started a subagent: Find the token refresh',
          '- Changed `src/login.ts`: +3 −1',
          '- Created `src/new.ts`: +10',
          '- Also read 2 files',
        ].join('\n'),
        '> Note: Switched to the Work account.',
        '## You',
        'Now push it.',
        '## Claude Code',
        '**Asked:** Which remote?\n\n**Answer:** origin',
        '*The turn failed: You have hit your limit.*',
        '## You',
        '*Waiting to be sent:*\n\nAnd tag it.',
      ].join('\n\n') + '\n',
    )
    expect(text).not.toContain('SECRET OUTPUT')
    expect(text).not.toContain('u1')
  })

  it('lists the edits so far for a turn still under way, and names a chat with nothing known', () => {
    const live: ChatItem[] = [
      { id: 'u1', kind: 'user', at: 1, parts: [{ text: 'Go' }] },
      {
        id: 'e1',
        kind: 'tool',
        tool: 'edit',
        name: 'Edit',
        title: 'a.ts',
        state: 'running',
        file: { path: '/elsewhere/a.ts', added: 1, removed: 0 },
      },
    ]
    expect(chatMarkdown({ title: '  ', cwd: '' }, live)).toBe(
      [
        '# Chat',
        '## You',
        'Go',
        '## Agent',
        '**Steps** (1)\n\n- Changed `/elsewhere/a.ts`: +1',
      ].join('\n\n') + '\n',
    )
  })

  it('keeps backticks inside inline code', () => {
    expect(inlineCode('echo `date`')).toBe('`` echo `date` ``')
    expect(inlineCode('a\n  b')).toBe('`a b`')
    expect(inlineCode('`x`')).toBe('`` `x` ``')
  })
})
