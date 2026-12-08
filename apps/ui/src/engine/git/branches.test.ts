import { methods } from '@harness/contracts'
import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer against the real protocol, so
// what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../../../../web/src/test-transport.js'
import { createConnection } from '../core/connection'
import type { MethodName } from '../core/dev'
import { createWorkspaceService, said, startOptions, WORKSPACE_WORDS } from './branches'

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(answers: Answers = {}, threads: Record<string, string> = { 'ui-1': 'th-1' }) {
  const resolver: TestRequestResolver = (method, params) => {
    // What the engine asks must be what the server takes.
    methods[method].params.parse(params)
    const answer = answers[method]
    if (!answer) throw new Error(`unknown method: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const told: HostMessage[] = []
  const service = createWorkspaceService({
    connection,
    emit: (message) => told.push(message),
    threadOf: (chat) => threads[chat],
  })
  const answered = async (count = 1) => {
    for (let i = 0; i < 50 && told.length < count; i++) await new Promise((r) => setTimeout(r, 0))
    return told
  }
  return { service, transport, told, answered }
}

describe('startOptions', () => {
  it('starts in the folder itself unless a private checkout is asked for', () => {
    expect(startOptions(undefined)).toEqual({})
    expect(startOptions({})).toEqual({})
    expect(startOptions({ isolate: false, base: 'main' })).toEqual({})
  })

  it('makes a private checkout from the base branch, or from where the folder is', () => {
    expect(startOptions({ isolate: true, base: 'feature/x' })).toEqual({
      isolate: true,
      baseRef: 'feature/x',
    })
    expect(startOptions({ isolate: true })).toEqual({ isolate: true })
    expect(startOptions({ isolate: true, base: '  ' })).toEqual({ isolate: true })
  })

  it('never passes a base that git would read as an option', () => {
    expect(startOptions({ isolate: true, base: '--orphan' })).toEqual({ isolate: true })
  })
})

describe('said', () => {
  it('passes the server’s own sentence through, and names an older server', () => {
    expect(said(new Error('Cannot switch to main: local changes would be overwritten.'), 'x')).toBe(
      'Cannot switch to main: local changes would be overwritten.',
    )
    expect(said(new Error('unknown method: workspace.switchBranch'), 'x')).toBe(
      WORKSPACE_WORDS.unsupported,
    )
    expect(said(undefined, 'fallback')).toBe('fallback')
  })
})

describe('branch.switch', () => {
  it('switches the folder and says the branch it is on now', async () => {
    const asked: unknown[] = []
    const { service, answered } = engine({
      'workspace.switchBranch': (params: { path: string; branch: string }) => {
        asked.push(params)
        return { branch: params.branch, added: 0, removed: 0, dirtyFiles: 0 }
      },
    })
    service.handle({ type: 'branch.switch', id: 'a', cwd: 'E:/work/app', branch: 'feature' })
    expect(await answered()).toEqual([
      { type: 'branch.switched', id: 'a', ok: true, branch: 'feature' },
    ])
    expect(asked).toEqual([{ path: 'E:/work/app', branch: 'feature' }])
  })

  it('says git’s reason when the checkout can’t switch', async () => {
    const { service, answered } = engine({
      'workspace.switchBranch': () => {
        throw new Error(
          'Cannot switch to main: local changes to README.md would be overwritten. Commit or stash them first.',
        )
      },
    })
    service.handle({ type: 'branch.switch', id: 'b', cwd: 'E:/work/app', branch: 'main' })
    expect(await answered()).toEqual([
      {
        type: 'branch.switched',
        id: 'b',
        ok: false,
        error:
          'Cannot switch to main: local changes to README.md would be overwritten. Commit or stash them first.',
      },
    ])
  })

  it('asks nothing without a folder or a branch', async () => {
    const { service, transport, answered } = engine({})
    service.handle({ type: 'branch.switch', id: 'c', cwd: '', branch: 'main' })
    expect((await answered())[0]).toMatchObject({ id: 'c', ok: false })
    expect(transport.requests).toHaveLength(0)
  })
})

describe('checkout.check', () => {
  it('asks the server about the chat’s own checkout, by the server’s id', async () => {
    const asked: unknown[] = []
    const { service, answered } = engine({
      'thread.unsavedWork': (params: { threadId: string }) => {
        asked.push(params)
        return { isolated: true, uncommitted: true }
      },
    })
    service.handle({ type: 'checkout.check', id: 'd', chat: 'ui-1' })
    expect(await answered()).toEqual([
      { type: 'checkout.state', id: 'd', isolated: true, uncommitted: true },
    ])
    expect(asked).toEqual([{ threadId: 'th-1' }])
  })

  it('a chat the server never made has no checkout of its own', async () => {
    const { service, transport, answered } = engine({})
    service.handle({ type: 'checkout.check', id: 'e', chat: 'not-made' })
    expect(await answered()).toEqual([
      { type: 'checkout.state', id: 'e', isolated: false, uncommitted: false },
    ])
    expect(transport.requests).toHaveLength(0)
  })
})

describe('checkout.discard', () => {
  it('removes the checkout with its uncommitted work, forced: the person said so', async () => {
    const asked: unknown[] = []
    const { service, answered } = engine({
      'thread.discardWorktree': (params: { threadId: string; force?: boolean }) => {
        asked.push(params)
        return {}
      },
    })
    service.handle({ type: 'checkout.discard', id: 'f', chat: 'ui-1' })
    expect(await answered()).toEqual([{ type: 'checkout.discarded', id: 'f', ok: true }])
    expect(asked).toEqual([{ threadId: 'th-1', force: true }])
  })

  it('says why when the server keeps it', async () => {
    const { service, answered } = engine({
      'thread.discardWorktree': () => {
        throw new Error(
          'This checkout is used by another project or chat. Remove those references before discarding it.',
        )
      },
    })
    service.handle({ type: 'checkout.discard', id: 'g', chat: 'ui-1' })
    expect(await answered()).toEqual([
      {
        type: 'checkout.discarded',
        id: 'g',
        ok: false,
        error:
          'This checkout is used by another project or chat. Remove those references before discarding it.',
      },
    ])
  })
})
