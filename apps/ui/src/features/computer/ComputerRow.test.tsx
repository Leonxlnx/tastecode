// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLD_CLOSE_MS } from '../../FoldedRows'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
vi.mock('../../host', () => ({
  host: {
    engine: true,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../../shell', () => ({ shellBridge: () => undefined }))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))

const { ComputerRow } = await import('./ComputerRow')

const using = (...chats: string[]) =>
  act(async () =>
    heard.forEach((listener) =>
      listener({
        type: 'computer.state',
        computer: {
          known: true,
          available: true,
          enabled: true,
          using: chats.map((chat) => ({ chat })),
        },
      }),
    ),
  )

let root: Root
let page: HTMLElement
beforeEach(async () => {
  vi.useFakeTimers()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await act(async () => root.render(<ComputerRow chat="c1" />))
})
afterEach(async () => {
  await using()
  await act(async () => root.unmount())
  page.remove()
  vi.useRealTimers()
})

describe('the row over the box while an agent uses the computer', () => {
  it('keeps no moving mark in a chat that does not', async () => {
    expect(page.querySelector('.yl-run')).toBeNull()
    await using('c2')
    expect(page.querySelector('.yl-run')).toBeNull()
  })

  it('is there while the chat uses it, and until its fold has shut', async () => {
    await using('c1')
    expect(page.querySelector('.yl-acc[data-open] .yl-run')).not.toBeNull()
    expect(page.textContent).toContain('Using your computer')
    await using()
    expect(page.querySelector('.yl-acc[data-open]')).toBeNull()
    expect(page.querySelector('.yl-run')).not.toBeNull()
    await act(async () => vi.advanceTimersByTime(FOLD_CLOSE_MS))
    expect(page.querySelector('.yl-run')).toBeNull()
  })
})
