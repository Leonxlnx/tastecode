// @vitest-environment happy-dom
import type { ChatCommand } from '@yolren/contracts'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The row highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))

const { listed, SlashMenu } = await import('./SlashMenu')
const { commandsFor } = await import('./chat/commands')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const theirs: ChatCommand[] = [
  { name: 'compact', description: 'Shorten the conversation' },
  { name: 'status', description: 'What the agent would say' },
  { name: 'release', description: 'The agent’s release' },
  { name: 'release', description: 'Cut a release', own: true },
  { name: 'release', description: 'Cut a release, listed again', own: true },
]
const saved: ChatCommand[] = [{ name: 'cleanup', description: 'Tidy it up', text: 'Tidy it up' }]
const all = commandsFor(theirs, true, {}, saved)
const rows = (typed: string) =>
  listed(all, typed, 'Codex').map((row) => `${row.group}: ${row.name}`)

describe('the commands under /', () => {
  it('stand by whose they are, each name once', () => {
    const own = rows('').filter((row) => row.startsWith('Syntax: '))
    expect(own).toContain('Syntax: status')
    expect(rows('').slice(own.length)).toEqual([
      'Saved prompts: cleanup',
      'Yours: release',
      'Codex: compact',
    ])
  })

  it('keep the best match on top, with its group', () => {
    expect(rows('c')).toEqual(['Syntax: clear', 'Saved prompts: cleanup', 'Codex: compact'])
    expect(rows('comp')[0]).toBe('Codex: compact')
  })

  it('put a name that begins that way before one only called so too', () => {
    // /clear is /reset as well.
    const found = rows('re').map((row) => row.split(': ')[1])
    expect(found.indexOf('rename')).toBeGreaterThanOrEqual(0)
    expect(found.indexOf('rename')).toBeLessThan(found.indexOf('clear'))
  })

  it('keep what only a description says for the end', () => {
    // The start of a word in it, not letters in the middle of one.
    expect(rows('orten')).toEqual([])
    expect(rows('conversation')).toEqual(['In the description: compact'])
    expect(rows('tab')).toEqual(['In the description: clear', 'In the description: fork'])
  })
})

describe('the sheet', () => {
  let root: Root
  let host: HTMLDivElement
  beforeEach(() => {
    host = document.createElement('div')
    host.className = 'nd'
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  const onActive = vi.fn()
  const draw = async (box: Partial<DOMRect>) => {
    const anchor = createRef<HTMLFormElement>()
    const menu = (open: boolean) => (
      <>
        <form ref={anchor} />
        <SlashMenu
          open={open}
          anchor={anchor}
          commands={listed(all, '', 'Codex')}
          active={0}
          onActive={onActive}
          onPick={() => {}}
        />
      </>
    )
    await act(async () => root.render(menu(false)))
    anchor.current!.getBoundingClientRect = () => box as DOMRect
    await act(async () => root.render(menu(true)))
  }
  const sheet = () => host.querySelector<HTMLElement>('.yl-slash')!

  it('has a heading over each group, and says it to a screen reader', async () => {
    await draw({ left: 40, right: 740, width: 700, top: 600, bottom: 700 })
    const groups = [...sheet().querySelectorAll('[role="group"]')]
    expect(groups.map((one) => one.getAttribute('aria-label'))).toEqual([
      'Syntax',
      'Saved prompts',
      'Yours',
      'Codex',
    ])
    expect(groups.map((one) => one.querySelector('.yl-slash__group')!.textContent)).toEqual(
      groups.map((one) => one.getAttribute('aria-label')),
    )
  })

  it('stands over its box, and under it where that is at the top of the window', async () => {
    await draw({ left: 40, right: 740, width: 700, top: 600, bottom: 700 })
    expect(sheet().dataset['side']).toBe('above')
    await draw({ left: 40, right: 740, width: 700, top: 90, bottom: 190 })
    expect(sheet().dataset['side']).toBe('below')
    expect(sheet().style.top).toBe('198px')
  })

  it('leaves the lit row to the keys while the pointer lies still', async () => {
    await draw({ left: 40, right: 740, width: 700, top: 600, bottom: 700 })
    onActive.mockClear()
    const row = sheet().querySelector('[data-at="2"]')!
    const point = (x: number, y: number) =>
      act(async () =>
        row.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, screenX: x, screenY: y }),
        ),
      )
    // The list moved under it: the browser says so without the pointer having moved.
    await point(100, 100)
    await point(100, 100)
    expect(onActive).not.toHaveBeenCalled()
    await point(101, 104)
    expect(onActive).toHaveBeenCalledWith(2)
  })
})
