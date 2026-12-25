// @vitest-environment happy-dom
// The last turn's card of changed files offers Commit and Create PR only where the chat's folder
// is a Git repository (a chat with no folder of its own, a plain folder: nothing to commit to).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const git = vi.hoisted(() => ({
  repo: false,
  clean: false,
  asked: [] as (string | null)[],
  reads: [] as unknown[],
}))
vi.mock('../agents', async (actual) => ({
  ...(await actual<typeof import('../agents')>()),
  useAccountOut: () => false,
  useAccountSignedOut: () => false,
}))
vi.mock('../icons', async (actual) => ({
  ...(await actual<typeof import('../icons')>()),
  RunningIcon: () => null,
}))
vi.mock('../features/git/where', async (actual) => ({
  ...(await actual<typeof import('../features/git/where')>()),
  useRepo: (path: string | null, fresh?: unknown) => {
    git.asked.push(path)
    if (fresh !== git.reads.at(-1)) git.reads.push(fresh)
    return path
      ? {
          path,
          repo: git.repo,
          branch: null,
          changed: { files: 0, added: 0, removed: 0 },
          ...(git.clean ? { clean: true } : {}),
        }
      : null
  },
}))

const { Turn } = await import('./items')
const { FilesRoot } = await import('../features/links/ChatLinks')

type TurnItem = Parameters<typeof Turn>[0]['item']
const DONE = {
  id: 'turn-1',
  kind: 'turn',
  state: 'done',
  ms: 7000,
  files: [{ path: 'page.html', added: 2, removed: 0, created: true }],
} as unknown as TurnItem

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  git.asked = []
  git.reads = []
  git.clean = false
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent)

function render(undone = false) {
  act(() =>
    root.render(
      <FilesRoot value="/work/chat">
        <Turn
          chat="chat-1"
          agent="claude-code"
          account="default"
          item={DONE}
          patches={new Map()}
          last
          undone={undone}
          busy={false}
          pr={undefined}
          said=""
          onFork={null}
          onChanges={() => {}}
          onSay={() => {}}
        />
      </FilesRoot>,
    ),
  )
}

describe('the card of changed files', () => {
  it('offers no Commit and no Create PR where the chat folder is no repository', () => {
    git.repo = false
    render()
    expect(git.asked).toContain('/work/chat')
    expect(buttons()).toContain('Review changes')
    expect(buttons()).not.toContain('Commit')
    expect(buttons()).not.toContain('Create PR')
  })

  it('offers both in a repository', () => {
    git.repo = true
    render()
    expect(buttons()).toContain('Commit')
    expect(buttons()).toContain('Create PR')
  })

  it('says before the press that both ask the agent', () => {
    git.repo = true
    render()
    const hint = (name: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === name)?.title
    expect(hint('Commit')).toBe('Asks the agent to commit')
    expect(hint('Create PR')).toBe('Asks the agent to open a pull request')
  })

  it('offers no Commit once everything is committed, but still a pull request', () => {
    git.repo = true
    git.clean = true
    render()
    expect(buttons()).not.toContain('Commit')
    expect(buttons()).toContain('Create PR')
  })

  it('offers neither once its changes were undone', () => {
    git.repo = true
    render(true)
    expect(buttons()).toContain('Review changes')
    expect(buttons()).not.toContain('Commit')
    expect(buttons()).not.toContain('Create PR')
  })

  it('reads the folder again when its changes are undone and when they are put back', () => {
    git.repo = true
    render(true)
    expect(git.reads).toHaveLength(1)
    render()
    expect(git.reads).toHaveLength(2)
    expect(buttons()).toContain('Commit')
    render(true)
    expect(git.reads).toHaveLength(3)
  })
})
