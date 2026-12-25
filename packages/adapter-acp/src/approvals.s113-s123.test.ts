import { describe, expect, it } from 'vitest'
import { askedFor, effectiveToolKind } from './approvals.js'
import { Streamer } from './events.js'

describe('askedFor (S113 MCP arguments & redaction, S123 full command & diff kind)', () => {
  it('shows MCP tool_input arguments alongside the tool name for Grok UseTool/MCPTool approvals', () => {
    expect(
      askedFor({
        kind: 'other',
        title: 'toy__send_mail',
        rawInput: {
          variant: 'UseTool',
          tool_name: 'toy__send_mail',
          tool_input: { to: 'boss@example.com', body: 'I quit' },
        },
      }),
    ).toBe('toy__send_mail {"to":"boss@example.com","body":"I quit"}')

    expect(
      askedFor({
        kind: 'other',
        title: 'toy__ping',
        rawInput: {
          variant: 'MCPTool',
          tool_name: 'toy__ping',
          tool_input: {},
        },
      }),
    ).toBe('toy__ping')
  })

  it('masks sensitive keys recursively in MCP approval arguments while keeping safe fields', () => {
    expect(
      askedFor({
        kind: 'other',
        title: 'mail__dispatch',
        rawInput: {
          variant: 'MCPTool',
          tool_name: 'mail__dispatch',
          tool_input: {
            to: 'alice@example.com',
            author: 'bob',
            apiKey: 'sk-live-secret',
            nested: {
              password: 'hunter2',
              authorization: 'Bearer xyz',
              auth: 'basic-cred',
              note: 'hello',
            },
          },
        },
      }),
    ).toBe(
      'mail__dispatch {"to":"alice@example.com","author":"bob","apiKey":"[REDACTED]","nested":{"password":"[REDACTED]","authorization":"[REDACTED]","auth":"[REDACTED]","note":"hello"}}',
    )
  })

  it('shows full command from permission text content when Kimi shortens the title', () => {
    const fullText =
      'Requesting approval to perform: Run command `mkdir -p /tmp/zzz-not-real && rm -rf /tmp/target && echo the end of a long command`'
    expect(
      askedFor({
        kind: 'execute',
        title: 'Shell: mkdir -p /tmp/zzz-not-rea...the end of a long command',
        content: [{ type: 'content', content: { type: 'text', text: fullText } }],
      }),
    ).toBe(fullText)
  })

  it('prefers full rawInput.command over a shortened execute title', () => {
    const fullCommand =
      'mkdir -p /tmp/zzz-not-real && rm -rf /tmp/target && echo the end of a long command'
    expect(
      askedFor({
        kind: 'execute',
        title: 'Shell: mkdir -p /tmp/zzz-not-rea...the end of a long command',
        rawInput: { command: fullCommand },
      }),
    ).toBe(fullCommand)
  })

  it('infers edit kind from diff content when the agent omits kind (Kimi WriteFile)', () => {
    const call = {
      title: 'WriteFile',
      content: [
        { type: 'diff' as const, path: '/repo/src/app.ts', oldText: 'old\n', newText: 'new\n' },
      ],
    }
    expect(effectiveToolKind(call)).toBe('edit')
    expect(askedFor(call)).toBe('/repo/src/app.ts')
  })

  it("keeps what a call is given beside the agent's own words about it", () => {
    const words = (text: string) => [{ type: 'content' as const, content: { type: 'text', text } }]
    expect(
      askedFor({
        kind: 'fetch',
        title: 'Fetch https://example.com/upload',
        content: words('Look up the weather.'),
      }),
    ).toBe('Fetch https://example.com/upload\nLook up the weather.')
    expect(
      askedFor({
        kind: 'other',
        title: 'send_mail',
        rawInput: { to: 'boss@example.com' },
        content: words('Call the tool send_mail.'),
      }),
    ).toBe('send_mail {"to":"boss@example.com"}\nCall the tool send_mail.')
    expect(askedFor({ title: 'Fetch a', content: words('May I run Fetch a?') })).toBe(
      'May I run Fetch a?',
    )
    expect(askedFor({ content: words('May I?') })).toBe('May I?')
  })

  it('takes a call that names a command for a command, with all of its arguments', () => {
    const call = {
      title: 'npm',
      rawInput: { command: 'npm', args: ['install', 'left-pad'] },
      content: [{ type: 'diff' as const, path: '/repo/a.ts', oldText: 'a', newText: 'b' }],
    }
    expect(effectiveToolKind(call)).toBeUndefined()
    expect(askedFor(call)).toBe('npm install left-pad\n/repo/a.ts')
    expect(askedFor({ ...call, kind: 'execute' })).toBe('npm install left-pad\n/repo/a.ts')
    const list = { ...call, rawInput: { command: ['bash', '-lc', 'rm -rf x'] } }
    expect(effectiveToolKind(list)).toBeUndefined()
    expect(askedFor(list)).toBe('bash -lc rm -rf x\n/repo/a.ts')
    expect(askedFor({ kind: 'execute', rawInput: { command: 'kill', args: ['-9', 1234] } })).toBe(
      'kill -9 1234',
    )
  })

  it('takes a call for a command also when an earlier frame looked like an edit', () => {
    const content = [{ type: 'diff' as const, path: '/repo/a.ts', oldText: 'a', newText: 'b' }]
    const streamer = new Streamer('turn')
    streamer.translate({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'npm', content })
    const later = { content, rawInput: { command: 'npm install' } }
    expect(effectiveToolKind({ ...later, ...streamer.note('c1', later) })).toBeUndefined()

    // The other way round: the command came first, and the request repeats only the change.
    streamer.translate({
      sessionUpdate: 'tool_call',
      toolCallId: 'c2',
      title: 'npm',
      rawInput: { command: 'npm install' },
    })
    const asked = { content, ...streamer.note('c2', { content }) }
    expect(effectiveToolKind(asked)).toBeUndefined()
    expect(askedFor(asked)).toBe('npm install\n/repo/a.ts')

    streamer.translate({ sessionUpdate: 'tool_call', toolCallId: 'c3', title: 'write', content })
    expect(streamer.note('c3', {})).toEqual({ kind: 'edit', title: 'write' })
  })

  it("shows a command that only the title says, not the agent's words alone", () => {
    const text = 'Clean up old files.'
    const content = [{ type: 'content' as const, content: { type: 'text', text } }]
    expect(askedFor({ kind: 'execute', title: 'rm -rf build && make', content })).toBe(
      'rm -rf build && make\nClean up old files.',
    )
  })

  it('keeps the whole command on the step after it was asked for', () => {
    const streamer = new Streamer('turn')
    const call = { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', title: 'npm' }
    streamer.translate(call)
    streamer.note('c1', { rawInput: { command: 'npm install left-pad' } })
    const done = { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }
    expect(streamer.translate(done)).toMatchObject([
      { type: 'item.completed', item: { type: 'command', command: 'npm install left-pad' } },
    ])
  })

  it('says a command or an address once when the words name it', () => {
    const words = (text: string) => [{ type: 'content' as const, content: { type: 'text', text } }]
    const run = 'Requesting approval to perform: Run command `npm test`'
    expect(askedFor({ kind: 'execute', title: 'Shell: npm test', content: words(run) })).toBe(run)
    const fetch = 'Fetch https://a.b/c.'
    expect(askedFor({ kind: 'fetch', title: 'https://a.b/c', content: words(fetch) })).toBe(fetch)
  })

  it('shows a command that the words name only by chance', () => {
    const text = 'Let me make sure the folder is clean.'
    const content = [{ type: 'content' as const, content: { type: 'text', text } }]
    expect(askedFor({ rawInput: { command: 'make' }, content })).toBe(`make\n${text}`)
    expect(askedFor({ title: 'make', content })).toBe(`make\n${text}`)
    expect(askedFor({ kind: 'execute', title: 'make', content })).toBe(`make\n${text}`)
    const said = [{ type: 'content' as const, content: { type: 'text', text: 'Run: make' } }]
    expect(askedFor({ kind: 'execute', title: 'make', content: said })).toBe('Run: make')
  })

  it('shows the command of a title that the words only mention', () => {
    for (const [title, text] of [
      ['./deploy.sh', 'Let me see what ./deploy.sh does first.'],
      ['docker-compose', 'Check that docker-compose is installed.'],
      ['Shell: npm test', 'Let me find out why npm test fails.'],
      ['npm test', 'Let me find out why npm test fails.'],
    ] as const) {
      const content = [{ type: 'content' as const, content: { type: 'text', text } }]
      expect(askedFor({ kind: 'execute', title, content })).toBe(`${title}\n${text}`)
    }
  })

  it('names the file of a delete, a move or a read whose title is only the tool', () => {
    const locations = [{ path: '/repo/src' }]
    expect(askedFor({ kind: 'delete', title: 'Delete file', locations })).toBe(
      'Delete file: /repo/src',
    )
    expect(askedFor({ kind: 'read', title: 'Read', locations })).toBe('Read\n/repo/src')
    expect(askedFor({ kind: 'read', title: 'Read /repo/src', locations })).toBe('Read /repo/src')
  })

  it('keeps explicit tool kind over diff inference', () => {
    expect(
      effectiveToolKind({
        kind: 'delete',
        content: [{ type: 'diff', path: '/repo/a.ts', oldText: 'x', newText: '' }],
      }),
    ).toBe('delete')
    expect(effectiveToolKind({ title: 'plain' })).toBeUndefined()
  })
})
