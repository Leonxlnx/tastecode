import { describe, expect, it } from 'vitest'
import { askedFor, effectiveToolKind } from './approvals.js'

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
    expect(askedFor(call)).toBe('npm install left-pad')
    expect(askedFor({ ...call, kind: 'execute' })).toBe('npm install left-pad')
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
