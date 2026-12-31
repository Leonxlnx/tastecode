// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatHelper, ChatWorkflow, ChatWorkflowAgent } from '@yolren/contracts'

vi.mock('../running', () => ({ drawRunning: () => {} }))
const { phasesOf, WorkflowAgents } = await import('./Workflow')

const agent = (id: string, state: ChatWorkflowAgent['state'], more: object = {}) =>
  ({ id, label: id, state, ...more }) as ChatWorkflowAgent
const PHASES = ['Map', 'Review', 'Verify']
/** 22 agents: 4 mapped, 14 review (the third failed), 4 wait to verify. */
const AGENTS = [
  ...Array.from({ length: 4 }, (_, n) => agent(`map ${n}`, 'done', { phase: 0, ms: 60_000 })),
  ...Array.from({ length: 14 }, (_, n) =>
    agent(`review ${n}`, n === 2 ? 'failed' : n < 3 ? 'done' : 'running', { phase: 1 }),
  ),
  ...Array.from({ length: 4 }, (_, n) => agent(`verify ${n}`, 'queued', { phase: 2 })),
]
const FLOW: ChatWorkflow = { total: 22, ended: 7, failed: 1, phases: PHASES, agents: AGENTS }

const talks: string[] = []
function Opened(of: { helper: ChatHelper; workflow: ChatWorkflow }) {
  const [hand, setHand] = useState<ReadonlyMap<string, boolean>>(new Map())
  return (
    <WorkflowAgents {...of} hand={hand} onHand={setHand} onTalk={(id) => void talks.push(id)} />
  )
}
let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
  talks.length = 0
})
function page(workflow: ChatWorkflow, state: ChatHelper['state'] = 'running') {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  const helper: ChatHelper = { item: 'w', at: 0, state, workflow }
  act(() => root!.render(<Opened helper={helper} workflow={workflow} />))
  const all = (what: string) => [...box.querySelectorAll<HTMLElement>(what)]
  const texts = (what: string) => all(what).map((one) => one.textContent)
  const press = (what: string, words: string) =>
    act(() =>
      all(what)
        .find((one) => one.textContent!.includes(words))!
        .click(),
    )
  return { all, texts, press }
}

it('has its agents by phase, with the one at work and what failed open', () => {
  const { texts, press } = page(FLOW)
  expect(texts('.f-flow__head')).toEqual([
    'Map4 agents',
    'Review3 of 14 done · 1 failed',
    'Verify0 of 4 done',
  ])
  expect(texts('.f-flow__title')).toEqual(AGENTS.slice(4, 18).map((one) => one.label))
  press('.f-flow__head', 'Map')
  expect(texts('.f-flow__title')).toHaveLength(18)
  press('.f-flow__head', 'Review')
  expect(texts('.f-flow__title')).toEqual(['map 0', 'map 1', 'map 2', 'map 3'])
})

it('says of a phase none of its agents ran in whether that comes yet', () => {
  const early = { ...FLOW, agents: AGENTS.slice(0, 4) }
  expect(page(early).texts('.f-flow__when')).toContain('Not started')
  act(() => root!.unmount())
  expect(page(early, 'stopped').texts('.f-flow__when')).toContain('Not reached')
})

it('opens an agent to what it was asked, what it does and its result', () => {
  const one = agent('Check the menu', 'running', {
    model: 'claude-opus-5-6',
    modelName: 'Opus 5.6',
    task: 'Look at the menu.',
    now: 'Reading rows.ts',
    tools: 4,
    transcript: 'saved',
  })
  const failed = agent('Check the list', 'failed', { report: 'No such file.', ms: 5_000 })
  const { all, texts, press } = page({ total: 2, ended: 1, failed: 1, agents: [one, failed] })
  // Without phases there is nothing to group.
  expect(all('.f-flow__head')).toEqual([])
  expect(texts('.f-work__line')).toEqual(['Reading rows.ts', 'No such file.'])
  expect(texts('.f-flow__model')).toEqual(['Opus 5.6', ''])
  expect(texts('.f-flow__when')[1]).toBe('Failed · 5s')
  press('.f-flow__row', 'Check the menu')
  expect(texts('.f-flow__more')).toEqual([
    'Opus 5.6 · 4 stepsAskedLook at the menu.NowReading rows.tsOpen conversation',
  ])
  press('.f-flow__talk', 'Open')
  expect(talks).toEqual(['Check the menu'])
  press('.f-flow__row', 'Check the list')
  expect(texts('.f-flow__more')[1]).toBe('Why it failedNo such file.')
})

it('keeps agents told of no phase, after those that were', () => {
  const list = phasesOf({
    ...FLOW,
    agents: [agent('lost', 'done'), agent('a', 'done', { phase: 1 })],
  })
  expect(list.map(({ name, agents }) => [name, agents.map((one) => one.id)])).toEqual([
    ['Map', []],
    ['Review', ['a']],
    ['Verify', []],
    [undefined, ['lost']],
  ])
})
