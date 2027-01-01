// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Tool } from './items'
import { summary } from './work-summary'

const row = (over: Partial<Tool> & Pick<Tool, 'tool' | 'title'>): Tool => ({
  id: Math.random().toString(36),
  kind: 'tool',
  name: over.tool,
  state: 'done',
  ...over,
})

describe("a group of steps' closed header", () => {
  it('says a new file was written, not edited', () => {
    const write = row({
      tool: 'edit',
      title: 'Write',
      detail: 'index.html',
      file: { path: 'index.html', added: 7, removed: 0, created: true },
    })
    expect(summary([write])).toBe('Wrote 1 file')
    const edit = row({
      tool: 'edit',
      title: 'Edit',
      detail: 'app.ts',
      file: { path: 'app.ts', added: 1, removed: 1 },
    })
    expect(summary([write, edit, row({ tool: 'run', title: 'Run', detail: 'pnpm test' })])).toBe(
      'Wrote 1 file, edited 1, ran 1 command',
    )
  })

  it('counts the files that were edited, not the edits', () => {
    const edit = (path: string) =>
      row({ tool: 'edit', title: 'Edit', detail: path, file: { path, added: 1, removed: 0 } })
    expect(
      summary([
        row({ tool: 'read', title: 'Read', detail: 'a.ts' }),
        edit('a.ts'),
        edit('a.ts'),
        edit('b.ts'),
      ]),
    ).toBe('Read 1 file, edited 2')
  })

  it('calls a command that only looks what it does', () => {
    const run = (detail: string, over: Partial<Tool> = {}) =>
      row({ tool: 'run', title: 'Run', detail, ...over })
    // One file read in two pieces, and one the agent read with its own tool, are two files.
    expect(
      summary([
        run("sed -n '1,80p' src/a.ts"),
        run("sed -n '80,160p' src/a.ts"),
        row({ tool: 'read', title: 'Read', detail: 'src/b.ts' }),
        run('rg -n signIn src'),
        run('ls src'),
        run('pnpm test'),
      ]),
    ).toBe('Read 2 files, searched once, listed files, ran 1 command')
  })

  it('says how many steps failed on the way, at the end', () => {
    const run = (state: Tool['state']) =>
      row({ tool: 'run', title: 'Run', detail: 'pnpm test', state })
    expect(summary([run('done'), run('failed'), run('done')])).toBe('Ran 3 commands, 1 failed')
    // A subagent's are said with the subagents.
    expect(summary([row({ tool: 'agent', title: 'Subagent', state: 'failed' })])).toBe(
      'Started 1 subagent (1 failed)',
    )
  })

  it('groups the thousands of a long turn', () => {
    const many = (count: number, tool: Tool['tool']) =>
      Array.from({ length: count }, (_, n) => row({ tool, title: 'Run', detail: `${n}` }))
    expect(summary([...many(5354, 'run'), ...many(2677, 'other')])).toBe(
      'Ran 5,354 commands, used 2,677 other tools',
    )
  })

  it('says that you were asked, not that a tool was used', () => {
    const ask = row({ tool: 'other', title: 'Ask a question' })
    expect(summary([ask])).toBe('Asked you a question')
    expect(summary([row({ tool: 'run', title: 'Run', detail: 'pnpm test' }), ask, ask])).toBe(
      'Ran 1 command, asked you 2 questions',
    )
  })

  it('says that you were pinged, where the ping went out', () => {
    const ping = { tool: 'other', title: 'Send you a ping' } as const
    const sent = row({ ...ping, output: 'The user has it on their screen as a notification.' })
    expect(summary([sent, sent])).toBe('Pinged you')
    const held = row({ ...ping, output: 'Not sent: the user muted this chat. Say it in the chat.' })
    expect(summary([held])).toBe('Used 1 other tool')
    // Nobody saw a call that broke, and of one without an answer nothing is known.
    const broke = row({ ...ping, state: 'failed', output: 'The window did not answer.' })
    expect(summary([broke])).not.toContain('inged you')
    expect(summary([row(ping)])).toBe('Used 1 other tool')
  })

  it('says how many of the subagents failed, and calls a workflow a workflow', () => {
    const agent = (over: Partial<Tool> = {}) => row({ tool: 'agent', title: 'Subagent', ...over })
    expect(summary([agent(), agent(), agent({ state: 'failed' })])).toBe(
      'Started 3 subagents (1 failed)',
    )
    const flow = agent({ name: 'Workflow', title: 'Workflow' })
    expect(summary([flow])).toBe('Started 1 workflow')
    expect(summary([agent(), flow])).toBe('Started 1 subagent, started 1 workflow')
  })

  it('does not say of a step that was not allowed that it was done', () => {
    const run = (state: Tool['state']) =>
      row({ tool: 'run', title: 'Run', detail: 'pnpm test', state })
    expect(summary([run('done'), run('denied'), run('denied')])).toBe(
      'Ran 1 command, 2 steps not allowed',
    )
    expect(summary([run('denied')])).toBe('1 step not allowed')
  })

  it('says a look at running work only of steps that are nothing else', () => {
    const look = row({ tool: 'other', name: 'wait', title: 'Wait for a running command' })
    expect(summary([look, look])).toBe('Waited for running work')
    expect(summary([look, row({ tool: 'run', title: 'Run', detail: 'pnpm test' }), look])).toBe(
      'Ran 1 command',
    )
    // Thoughts alone have no steps to speak of.
    expect(summary([])).toBe('')
  })

  it("counts Claude Code's own plan file as the plan, not as an edit or another tool", () => {
    const tools = [
      row({ tool: 'read', title: 'Read', detail: 'todo.txt' }),
      row({ tool: 'other', name: 'plan_file', title: 'Write the plan', detail: 'warm-hearth.md' }),
    ]
    expect(summary(tools)).toBe('Read 1 file, wrote the plan')
  })
})
