// @vitest-environment happy-dom
// An armed turn is dropped by whatever the person does to the chat instead.
import type { ChatSetup } from '@yolren/contracts'
import { beforeEach, describe, expect, it } from 'vitest'
import { armedNow, armResume, reloadResumes, type Armed } from './resume'
import { deleteChat, sendMessage, setChatSetup, stopChat } from './store'

const SETUP: ChatSetup = { agent: 'codex', model: 'gpt', effort: 'medium', mode: 'auto' }
const ENTRY: Armed = { turn: 't', at: 1, agent: 'codex', account: 'default', setup: SETUP }

beforeEach(() => {
  localStorage.clear()
  reloadResumes()
  armResume('chat-1', ENTRY)
  armResume('chat-2', ENTRY)
})

describe('an armed turn is dropped', () => {
  it('when the person sends something else in that chat', () => {
    sendMessage('chat-1', [{ text: 'something else' }], SETUP)
    expect(Object.keys(armedNow())).toEqual(['chat-2'])
  })

  it('when the chat is stopped or deleted', () => {
    stopChat('chat-1')
    deleteChat('chat-2')
    expect(armedNow()).toEqual({})
  })

  it('when the chat is moved to another account or agent, not by a model change', () => {
    setChatSetup('chat-1', { model: 'other' })
    setChatSetup('chat-1', { account: 'default' })
    expect(Object.keys(armedNow())).toEqual(['chat-1', 'chat-2'])
    setChatSetup('chat-1', { account: 'work' })
    setChatSetup('chat-2', { agent: 'claude-code' })
    expect(armedNow()).toEqual({})
  })
})
