import { describe, expect, it } from 'vitest'
import { CHAT_READS, chatChangedBy } from './chat-changes.js'

describe('what a request does to a chat, for computer use', () => {
  it('counts every request that names a chat as a change, except the listed reads', () => {
    // A provider's own approval, the agent's question, the provider, settings, access mode.
    expect(
      chatChangedBy('thread.respondToApproval', {
        threadId: 't',
        approvalId: 'codex-approval-1',
        decision: 'approve',
      }),
    ).toBe('t')
    expect(
      chatChangedBy('thread.respondToUserInput', { threadId: 't', requestId: 'r', answers: {} }),
    ).toBe('t')
    expect(chatChangedBy('thread.changeProvider', { threadId: 't', provider: 'codex' })).toBe('t')
    expect(chatChangedBy('thread.setSettings', { threadId: 't', model: 'm' })).toBe('t')
    expect(chatChangedBy('thread.setApproval', { threadId: 't', approval: 'full' })).toBe('t')
    expect(chatChangedBy('thread.sendTurn', { threadId: 't', text: 'go on' })).toBe('t')
    expect(chatChangedBy('thread.steerQueuedTurn', { threadId: 't', queuedTurnId: 'q' })).toBe('t')
    expect(chatChangedBy('thread.restore', { threadId: 't', checkpointId: 1 })).toBe('t')
    expect(chatChangedBy('thread.rename', { threadId: 't', title: 'x' })).toBe('t')
    for (const method of CHAT_READS)
      expect(chatChangedBy(method, { threadId: 't' })).toBeUndefined()
    expect(CHAT_READS.has('thread.settings')).toBe(true)
    expect(CHAT_READS.has('thread.setSettings')).toBe(false)
  })

  it("leaves a no or a stop to a computer-use ask to the broker, and needs a chat's name", () => {
    for (const decision of ['deny', 'abort', 'approve']) {
      expect(
        chatChangedBy('thread.respondToApproval', {
          threadId: 't',
          approvalId: 'computer-use-1',
          decision,
        }),
      ).toBeUndefined()
    }
    expect(chatChangedBy('system.info', {})).toBeUndefined()
    expect(chatChangedBy('thread.setSettings', { threadId: '' })).toBeUndefined()
    expect(chatChangedBy('thread.setSettings', null)).toBeUndefined()
  })
})
