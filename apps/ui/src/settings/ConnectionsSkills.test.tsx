// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The host as the desktop app has it, minus the engine: whatever the page asks it for is kept.
const sent = vi.hoisted(() => [] as { type: string }[])
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    demo: false,
    send: (message: { type: string }) => void sent.push(message),
    on: () => () => {},
  },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
// The two per-agent lists stand in for themselves: they are the engine's, tested on their own.
vi.mock('./McpServers', () => ({
  McpServers: ({ cwd }: { cwd: string }) => <section data-list="mcp" data-cwd={cwd} />,
}))
vi.mock('./SkillList', () => ({
  SkillList: ({ cwd }: { cwd: string }) => <section data-list="skills" data-cwd={cwd} />,
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  sent.length = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)))

describe('Settings › Connections and Skills', () => {
  it.each([
    ['connections', 'mcp'],
    ['skills', 'skills'],
  ] as const)(
    '%s shows only the per-agent list and asks the host for nothing',
    async (section, list) => {
      act(() => root.render(<Settings section={section} onClose={() => {}} />))
      await settle()
      const content = page.querySelector('.yl-set__content')!
      expect(content.querySelector(`[data-list="${list}"]`)).not.toBeNull()
      // Its first and only child: nothing of Claude Code's own above it.
      expect(content.children).toHaveLength(1)
      expect(content.textContent).not.toMatch(/Claude Code/)
      expect(sent.filter((one) => /^(mcp|skills)\./.test(one.type))).toEqual([])
    },
  )
})
