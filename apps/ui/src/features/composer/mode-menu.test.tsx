// @vitest-environment happy-dom
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { ChoiceMenu } from '../../ChoiceMenu'
import { PLAN_MODE } from '../../chat/plan'
import { PERMISSIONS } from '../../places'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

const MODES = [...PERMISSIONS, PLAN_MODE]

describe('the Mode menu', () => {
  it('shows each mode on one line, with a few words only for the row pointed at', async () => {
    const nd = document.createElement('div')
    nd.className = 'nd'
    const button = document.createElement('button')
    nd.append(button)
    document.body.append(nd)
    const anchor = createRef<HTMLElement>()
    anchor.current = button
    const root = createRoot(document.createElement('div'))
    await act(async () =>
      root.render(
        <ChoiceMenu
          open
          fromKeys={false}
          anchor={anchor}
          label="Mode"
          heading="Mode"
          numbered
          hint
          width={260}
          choices={MODES.map((one) => ({
            id: one.id,
            label: one.label,
            detail: one.short,
            icon: <one.icon />,
          }))}
          value="full"
          onPick={() => {}}
          onClose={() => {}}
        />,
      ),
    )
    const rows = [...nd.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(rows.map((row) => row.textContent)).toEqual([
      'Ask first1',
      'Auto-approve2',
      'Auto-review3',
      'Full access4',
      'Plan5',
    ])
    expect(nd.querySelector('.yl-dd__item--two')).toBeNull()
    expect(nd.querySelector('.yl-dd__detail')).toBeNull()
    // A screen reader still hears what each mode does.
    expect(rows[0]!.getAttribute('aria-description')).toBe('Asks before edits and commands')
    // One line of words: the chosen mode's, then the one pointed at.
    const hint = nd.querySelector('.yl-dd__hint')!
    expect(hint.textContent).toBe('Runs anything, never asks')
    await act(async () => rows[4]!.dispatchEvent(new Event('pointerenter', { bubbles: false })))
    // happy-dom routes React's pointerenter through pointerover.
    await act(async () => rows[4]!.dispatchEvent(new Event('pointerover', { bubbles: true })))
    expect(hint.textContent).toBe('Plans only, changes no files')
    for (const one of MODES) expect(one.short.split(' ').length).toBeLessThanOrEqual(5)
    await act(async () => root.unmount())
    nd.remove()
  })
})
