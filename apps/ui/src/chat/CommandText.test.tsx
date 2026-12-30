// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AskedStep } from '../panel/AskedStep'
import { CommandText } from './CommandText'
import { Steps, type Tool } from './items'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { Worker?: unknown }).Worker ??= class {
  onmessage = null
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const COMMAND = `powershell -NoProfile -Command "Get-ChildItem -Recurse |
  Where-Object { $_.Length -gt 1mb }"`
/** What no line may end in, in the order it stands there. */
const kept = (within: ParentNode) =>
  [...within.querySelectorAll('.yl-tl__hyphen')].map((one) => one.textContent)
const KEPT = ['-N', '-C', '-C', '-R', '-O', '-g']
const draw = (text: string) => {
  act(() => root.render(<CommandText text={text} />))
  expect(host.textContent).toBe(text)
  return kept(host)
}
const step = (state: Tool['state'], full: string | undefined, detail: string): Tool => ({
  id: 'r1',
  kind: 'tool',
  tool: 'run',
  name: 'command',
  title: 'Run',
  detail,
  ...(full ? { full } : {}),
  state,
})

it('keeps each hyphen with the letter after it and changes nothing in the text', () => {
  expect(draw(COMMAND)).toEqual(KEPT)
  expect(draw('claude --dangerously-skip-permissions -p')).toEqual(['--d', '-s', '-p', '-p'])
  expect(draw('echo "-😀" - -- a-')).toEqual(['-😀'])
  expect(draw('pnpm test')).toEqual([])
})

it('lets a word too long for a line end one at a hyphen, but not at the dash of its flag', () => {
  const folder = '/home/you/code/a-very-long-project-name/packages/interface'
  expect(draw(`ls ${folder} "--prefix=${folder}"`)).toEqual(['--p'])
})

it('stays quick with a very long word', () => {
  const began = performance.now()
  draw(`powershell -EncodedCommand ${'A'.repeat(200_000)}`)
  expect(performance.now() - began).toBeLessThan(2000)
})

it('does so wherever a whole command is asked about or opened', () => {
  act(() =>
    root.render(<Steps chat="c1" items={[step('asking', COMMAND, 'Get-ChildItem …')]} live />),
  )
  expect(kept(host.querySelector('.yl-tl__full')!)).toEqual(KEPT)
  // A short one stands in the card's own row, which wraps as well.
  act(() =>
    root.render(<Steps chat="c2" items={[step('asking', undefined, 'git push --dry-run')]} live />),
  )
  expect(host.querySelector('.yl-tl')!.textContent).toContain('git push --dry-run')
  expect(kept(host.querySelector('.yl-tl .yl-tl__detail')!)).toEqual(['--d', '-r'])
  act(() => root.render(<AskedStep step={step('asking', COMMAND, 'Get-ChildItem …')} />))
  expect(kept(host)).toEqual(KEPT)
  expect(host.textContent).toBe(COMMAND)
})

it('leaves a row that was never opened as plain text', () => {
  act(() =>
    root.render(<Steps chat="c3" items={[step('done', COMMAND, 'Get-ChildItem …')]} live />),
  )
  expect(kept(host)).toEqual([])
  act(() => host.querySelector<HTMLButtonElement>('.yl-tl .yl-tl__row')!.click())
  expect(kept(host.querySelector('.yl-tl__full')!)).toEqual(KEPT)
  expect(host.querySelector('.yl-tl__full')!.textContent).toBe(COMMAND)
})

// The test's page lays nothing out, so this reads the rule; the lines were seen in a real browser.
it('has a rule that keeps them on one line', () => {
  const css = readFileSync(path.join(import.meta.dirname, '../styles/chat.css'), 'utf8')
  expect(css.match(/\.yl-tl__hyphen \{([^}]*)\}/)?.[1]).toMatch(/white-space:\s*nowrap/)
})
