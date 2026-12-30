// @vitest-environment happy-dom
import type { ChatCommand } from '@yolren/contracts'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The row highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))

const { SlashMenu } = await import('./SlashMenu')
const { commandsFor } = await import('./chat/commands')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

const theirs: ChatCommand[] = [
  { name: 'compact', description: 'Shorten the conversation' },
  { name: 'release', description: 'Cut a release', own: true },
  {
    name: 'review',
    description: 'Look over the changes',
    hint: '[what to look at first, and what to leave out]',
    own: true,
  },
  {
    name: 'check',
    description: 'Check the changes',
    hint: 'low|medium|high|xhigh|max|ultra [--fix]',
  },
  {
    name: 'aim',
    description: 'Work until it is met',
    hint: '<what it is done with, in a sentence> | pause now | clear',
  },
]
const commands = commandsFor(theirs, true, {
  models: ['Opus 5.5', 'Sonnet 5.5'],
  efforts: ['Low', 'High'],
})

/** The card beside the sheet for one command, in a chat with `agent`. */
const card = async (name: string, agent?: string) => {
  const anchor = createRef<HTMLFormElement>()
  const menu = (open: boolean) => (
    <>
      <form ref={anchor} />
      <SlashMenu
        open={open}
        anchor={anchor}
        commands={commands}
        active={commands.findIndex((one) => one.name === name)}
        onActive={() => {}}
        onPick={() => {}}
        agent={agent}
      />
    </>
  )
  await act(async () => root.render(menu(false)))
  await act(async () => root.render(menu(true)))
  return {
    whose: host.querySelector('.yl-slash__about-whose')!.textContent,
    hint: host.querySelector('.yl-slash__about-hint')?.textContent,
  }
}

it('names the app for each of its own commands, also those with a hint of the agent in use', async () => {
  const own = (await card('status')).whose
  expect(own).not.toBe('Yours')
  expect((await card('model')).whose).toBe(own)
  expect((await card('effort')).whose).toBe(own)
  expect((await card('release')).whose).toBe('Yours')
})

it('names the agent in use for its built-in commands, not one agent for all', async () => {
  expect((await card('compact', 'Codex')).whose).toBe('Codex')
  expect((await card('compact', 'Claude Code')).whose).toBe('Claude Code')
  expect((await card('compact')).whose).toBe('')
})

it('breaks what a command takes between its choices, never inside a name', async () => {
  expect((await card('model')).hint).toBe('Opus\u00a05.5\u00a0| Sonnet\u00a05.5')
  expect((await card('rename')).hint).toBe('<name>')
})

it('breaks a sentence between its words, not inside one of them', async () => {
  const sentence = '[what to look at first, and what to leave out]'
  expect((await card('review')).hint).toBe(sentence)
  expect((await card('check')).hint?.split('\u200b')).toEqual([
    'low|',
    'medium|',
    'high|',
    'xhigh|',
    'max|',
    'ultra [--fix]',
  ])
  expect((await card('aim')).hint).toBe(
    '<what it is done with, in a sentence>\u00a0| pause\u00a0now\u00a0| clear',
  )
})
