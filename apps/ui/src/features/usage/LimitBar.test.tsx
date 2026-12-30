// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import type { AgentLimit } from '@yolren/contracts'
import { afterEach, expect, it } from 'vitest'
import { LimitBars } from './LimitBar'

afterEach(cleanup)

const limit = (label: string, percent: number): AgentLimit => ({
  id: label,
  label,
  percent,
  kind: 'week',
})
const shown = (limits: AgentLimit[]) => {
  const { container } = render(
    <LimitBars name="Example" limits={limits} display="used" now={1_000} />,
  )
  return [...container.children].map((one) =>
    one.matches('.yl-limit')
      ? [...one.querySelectorAll('.yl-limit__top > span')].map((part) => part.textContent)
      : one.textContent,
  )
}

it('says a family of models once over its bars', () => {
  expect(
    shown([
      limit('Gemini 5 hours', 0),
      limit('Gemini weekly', 1),
      limit('Claude and GPT 5 hours', 0),
      limit('Claude and GPT weekly', 7),
    ]),
  ).toEqual([
    'Gemini',
    ['5h', '0% used'],
    ['Weekly', '1% used'],
    'Claude and GPT',
    ['5h', '0% used'],
    ['Weekly', '7% used'],
  ])
  // Each bar is still called by the whole of its name.
  const bar = screen.getByRole('progressbar', { name: 'Example, Claude and GPT weekly' })
  expect(bar.getAttribute('aria-valuenow')).toBe('7')
})

it('says nothing over the limits of a plan that is not split', () => {
  expect(shown([limit('Session', 38), limit('Weekly', 91), limit('Opus weekly', 12)])).toEqual([
    ['Session', '38% used'],
    ['Weekly', '91% used'],
    ['Opus weekly', '12% used'],
  ])
})
