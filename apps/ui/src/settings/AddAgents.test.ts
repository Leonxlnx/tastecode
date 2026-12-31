import { describe, expect, it, vi } from 'vitest'
import type { AgentChoice } from '@yolren/contracts'

vi.mock('../agents', () => ({ logoFor: () => '' }))
const started = vi.hoisted(() => [] as string[])
vi.mock('../features/agentset/store', () => ({
  canSetUp: () => true,
  installAgent: (agent: string) => started.push(`install ${agent}`),
  listAgent: () => {},
  useSetup: () => ({}),
}))
vi.mock('./InstallCard', () => ({ openPage: (url: string) => started.push(`page ${url}`) }))

const { agentRows } = await import('./AddAgents')
const { installAsk, installIt } = await import('./InstallAsk')

const choice = (name: string, more: Partial<AgentChoice> = {}): AgentChoice => ({
  id: `acp:${name.toLowerCase()}`,
  name,
  added: false,
  installed: false,
  ...more,
})
const npm = { canInstall: true, install: 'npm install -g tool' }

describe('the menu of all agents', () => {
  it('puts what is here first, then what one press installs, then what waits for a program or takes steps', () => {
    const rows = agentRows({
      roster: [
        choice('Zeta', npm),
        choice('Guide', { guide: 'https://example.com' }),
        choice('Here', { installed: true, added: true }),
        choice('alpha', npm),
        choice('Waits', { ...npm, needs: 'Node.js' }),
      ],
      runs: [{ agent: 'acp:zeta', kind: 'install', phase: 'running' }],
    })
    expect(
      rows.map((row) => [
        row.group,
        row.label,
        // A search leaves the groups' names away: such a row says itself that it opens a page.
        typeof row.end === 'object' ? 'page' : (row.end ?? row.on),
      ]),
    ).toEqual([
      ['On this computer', 'Here', true],
      ['Install in one press', 'alpha', undefined],
      ['Install in one press', 'Zeta', 'Installing'],
      ['Needs Node.js first', 'Waits', undefined],
      ['Install in a few steps', 'Guide', 'page'],
    ])
    // Nothing is asked of one that is here, is on its way, or is only installed by its page.
    expect(rows.filter((row) => row.ask).map((row) => row.label)).toEqual(['alpha', 'Waits'])
  })

  it('shows whose line will run, whole, before it does', () => {
    const line = 'curl -fsSL https://example.com/a/very/long/way/to/install.sh | bash'
    expect(installAsk(choice('Droid', { ...npm, install: line, maker: 'Factory' }))).toMatchObject({
      title: 'Install Droid?',
      detail: 'Factory’s own way to install it. This will run on your computer:',
      code: line,
      verb: 'Install',
    })
  })

  it('sends to what is missing first instead of running a line that can’t work', () => {
    const waits = choice('Droid', { ...npm, needs: 'Node.js' })
    expect(installAsk(waits)).toMatchObject({ title: 'Droid needs Node.js', verb: 'Get Node.js' })
    expect(installAsk(waits)?.code).toBeUndefined()
    installIt(waits)
    expect(started).toEqual(['page https://nodejs.org/en/download'])
    const begun: string[] = []
    installIt(choice('Droid', npm), (agent) => begun.push(agent))
    expect(started.at(-1)).toBe('install acp:droid')
    expect(begun).toEqual(['acp:droid'])
  })
})
