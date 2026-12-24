// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FilesRoot } from '../features/links/ChatLinks'
import { AskedStep } from '../panel/AskedStep'
import { ChatMirror } from '../engine/chat/mirror'
import { chatRowsOf, type WorkRow } from './rows'

const answerAsk = vi.hoisted(() => vi.fn())

vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>()
  return { ...actual, answerAsk }
})

const { Steps } = await import('./items')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

const SETUP = { agent: 'claude', model: 'sonnet', effort: 'high', mode: 'ask' } as const

let host: HTMLElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  answerAsk.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('S013: ToolRow ignores double-clicks on Allow and Always', () => {
  it('ignores event.detail > 1 on Allow and Always, while accepting single and keyboard clicks', () => {
    const step = {
      id: 'ask:1',
      kind: 'tool' as const,
      tool: 'run' as const,
      name: 'command',
      title: 'Run',
      detail: 'npm test',
      state: 'asking' as const,
      always: 'Always this session',
    }
    act(() => root.render(<Steps chat="c1" items={[step]} live />))
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.yl-tl__ask button')]
    const alwaysBtn = buttons.find((b) => b.textContent === 'Always this session')!
    const allowBtn = buttons.find((b) => b.textContent === 'Allow')!

    act(() => {
      allowBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }),
      )
      alwaysBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }),
      )
    })
    expect(answerAsk).not.toHaveBeenCalled()

    act(() => {
      allowBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
      )
      alwaysBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }),
      )
    })
    expect(answerAsk).toHaveBeenCalledTimes(2)
    expect(answerAsk).toHaveBeenNthCalledWith(1, 'c1', 'ask:1', true)
    expect(answerAsk).toHaveBeenNthCalledWith(2, 'c1', 'ask:1', true, { always: true })
  })
})

describe('S054: file outside the project shows its full path while asking and when opened', () => {
  const CWD = '/w/app'
  const OUTSIDE = '/Users/k/.claude/settings.json'
  const DIFF = `--- a${OUTSIDE}\n+++ b${OUTSIDE}\n@@ -1 +1 @@\n-{"a":1}\n+{"a":2}\n`

  it('shows the full outside path on the card while asking and inside the opened row once done', () => {
    const mirror = new ChatMirror({ cwd: CWD, setup: SETUP, now: () => 1000 })
    mirror.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    mirror.apply(
      {
        type: 'item.started',
        item: {
          id: 'edit-1',
          turnId: 't1',
          type: 'file_change',
          status: 'started',
          path: OUTSIDE,
          text: DIFF,
          createdAt: 1001,
        },
      },
      2,
    )
    mirror.apply(
      {
        type: 'approval.requested',
        request: { id: 'req-1', kind: 'file_change', path: OUTSIDE, createdAt: 1002 },
      },
      3,
    )

    const askingRow = mirror.history().items[0]!
    expect(askingRow.kind).toBe('tool')
    if (askingRow.kind !== 'tool') return

    // Render with FilesRoot = /w/app as in the real chat column.
    act(() =>
      root.render(
        <FilesRoot value={CWD}>
          <Steps chat="c1" items={[askingRow]} live />
        </FilesRoot>,
      ),
    )
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe(OUTSIDE)
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__full')?.textContent).toBe(OUTSIDE)

    // Even if a ToolRow arrives with bare detail ('settings.json') and outside file.path, it still shows the full path.
    act(() =>
      root.render(
        <FilesRoot value={CWD}>
          <Steps chat="c1" items={[{ ...askingRow, detail: 'settings.json' }]} live />
        </FilesRoot>,
      ),
    )
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe(OUTSIDE)
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__full')?.textContent).toBe(OUTSIDE)

    // AskedStep (editor banner) also shows the full outside path.
    act(() => root.render(<AskedStep step={askingRow} />))
    expect(host.textContent).toContain(OUTSIDE)

    // Once allowed and completed, the closed row is calm (bare name), and opening it shows the full path.
    mirror.settleApproval('edit-1', true)
    mirror.apply(
      {
        type: 'item.completed',
        item: {
          id: 'edit-1',
          turnId: 't1',
          type: 'file_change',
          status: 'completed',
          path: OUTSIDE,
          text: DIFF,
          createdAt: 1001,
        },
      },
      4,
    )
    const doneRow = mirror.history().items[0]!
    expect(doneRow.kind).toBe('tool')
    if (doneRow.kind !== 'tool') return
    expect(doneRow.detail).toBe('settings.json')
    expect(doneRow.file?.path).toBe(OUTSIDE)

    act(() =>
      root.render(
        <FilesRoot value={CWD}>
          <Steps chat="c1" items={[doneRow]} live={false} />
        </FilesRoot>,
      ),
    )
    expect(host.querySelector('.yl-tl .yl-tl__detail')?.textContent).toBe('settings.json')
    const toggle = host.querySelector<HTMLButtonElement>('.yl-tl .yl-tl__row')!
    expect(toggle.disabled).toBe(false)
    act(() => toggle.click())
    expect(host.querySelector('.yl-acc[data-open] .yl-tl__full')?.textContent).toBe(OUTSIDE)
  })
})

describe('S055 & S056: open asking rows stay visible outside folded WorkRow', () => {
  it('keeps an asking steps row out of WorkRow.rows (in kept) until answered', () => {
    const mirror = new ChatMirror({ cwd: '/w/app', setup: SETUP, now: () => 1000 })
    mirror.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    mirror.apply(
      {
        type: 'item.completed',
        item: {
          id: 'u1',
          turnId: 't1',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'Schedule this',
          createdAt: 1000,
        },
      },
      2,
    )
    mirror.apply(
      {
        type: 'approval.requested',
        request: {
          id: 'app-ask-42',
          kind: 'permissions',
          reason: 'Save schedule',
          createdAt: 1001,
        },
      },
      3,
    )
    mirror.apply(
      {
        type: 'item.completed',
        item: {
          id: 'm1',
          turnId: 't1',
          type: 'message',
          role: 'assistant',
          status: 'completed',
          text: 'Waiting on your confirmation.',
          createdAt: 1002,
        },
      },
      4,
    )
    mirror.apply(
      { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1003 },
      5,
    )

    const { rows } = chatRowsOf(mirror.history().items)
    const work = rows.find((r): r is WorkRow => r.kind === 'work')!
    expect(work).toBeDefined()
    // The asking card is in `kept` (visible outside the closed "Worked for ..." accordion), not buried in `work.rows`.
    expect(work.rows).toEqual([])
    expect(
      work.kept.some((r) => r.kind === 'steps' && r.items.some((s) => s.id === 'ask:app-ask-42')),
    ).toBe(true)

    // Once resolved, it folds cleanly into `work.rows`.
    mirror.apply({ type: 'approval.resolved', id: 'app-ask-42', resolvedAt: 1010 }, 6)
    const after = chatRowsOf(mirror.history().items)
    const workAfter = after.rows.find((r): r is WorkRow => r.kind === 'work')!
    expect(workAfter.kept).toEqual([])
    expect(
      workAfter.rows.some(
        (r) => r.kind === 'steps' && r.items.some((s) => s.id === 'ask:app-ask-42'),
      ),
    ).toBe(true)
  })
})

describe('S077: multi-file Codex file_change populates per-file patches in chatRowsOf', () => {
  it('separates hunks per file on the turn files card instead of filing all under the first path', () => {
    const diff = [
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,1 +1,2 @@',
      ' const a = 1',
      '+const a2 = 2',
      '--- /dev/null',
      '+++ b/b.ts',
      '@@ -0,0 +1,1 @@',
      '+export const b = true',
      '--- a/secrets.env',
      '+++ b/secrets.env',
      '@@ -1,1 +1,1 @@',
      '-OLD=1',
      '+NEW=2',
    ].join('\n')

    const mirror = new ChatMirror({ cwd: '/w/app', setup: SETUP, now: () => 1000 })
    mirror.apply(
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1000 },
      },
      1,
    )
    mirror.apply(
      {
        type: 'item.completed',
        item: {
          id: 'fc-1',
          turnId: 't1',
          type: 'file_change',
          status: 'completed',
          path: '/w/app/a.ts',
          text: diff,
          linesAdded: 3,
          linesRemoved: 1,
          createdAt: 1001,
        },
      },
      2,
    )
    mirror.apply(
      { type: 'turn.completed', turnId: 't1', status: 'completed', completedAt: 1002 },
      3,
    )

    const { patches } = chatRowsOf(mirror.history().items)
    const turnPatches = patches.get('turn:t1')!
    expect([...turnPatches.keys()]).toEqual(['a.ts', 'b.ts', 'secrets.env'])
    expect(turnPatches.get('a.ts')!.flatMap((h) => h.lines)).toEqual([
      ' const a = 1',
      '+const a2 = 2',
    ])
    expect(turnPatches.get('b.ts')!.flatMap((h) => h.lines)).toEqual(['+export const b = true'])
    expect(turnPatches.get('secrets.env')!.flatMap((h) => h.lines)).toEqual(['-OLD=1', '+NEW=2'])
  })
})
