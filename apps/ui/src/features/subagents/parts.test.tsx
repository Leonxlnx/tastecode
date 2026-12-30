// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { HelperMeta } from './parts'

it('has a long name in a part of its own, so it is cut and not its work and time', () => {
  const name = 'reviewer-of-everything-'.repeat(8)
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    <HelperMeta helper={{ item: 'a', at: 0, state: 'done', name, tools: 3, ms: 61_000 }} />,
  )
  expect(host.querySelector('.f-subagents-who')!.textContent).toBe(name)
  expect(host.textContent).toBe(`${name} · 3 steps · 1m 1s`)
})
