// @vitest-environment happy-dom
import { createElement, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { bench, describe } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { TestTransport } from '../../ui/src/engine/lib/test-transport.js'
import { ThreadController } from './thread-controller.js'

const OPTIONS = { time: 1_200, warmupTime: 300 }
const STEPS = 100

/** One tool step as the wire delivers it: its row starts, then completes. */
function toolStep(index: number, status: 'started' | 'completed'): DomainEvent {
  return {
    type: status === 'started' ? 'item.started' : 'item.completed',
    item: {
      id: `tool-${index}`,
      turnId: 'turn',
      type: 'tool_call',
      status,
      text: status === 'started' ? '' : 'done',
      createdAt: index,
    },
  }
}

const frames: FrameRequestCallback[] = []
globalThis.requestAnimationFrame = (callback) => frames.push(callback)
globalThis.cancelAnimationFrame = () => undefined

/**
 * A burst of tool steps for the shown chat with a mounted structure subscriber,
 * as App and the transcript are. Each event is its own WebSocket task, so React
 * commits what was published before the next one arrives; then one frame runs.
 */
function burst() {
  const controller = new ThreadController(new TestTransport())
  controller.activate('thread')
  controller.setCursor('thread', 0)
  const store = controller.frames
  let commits = 0
  function Subscriber() {
    const state = useSyncExternalStore(store.subscribeStructure, store.getStructureSnapshot)
    commits += 1
    return createElement('output', null, state.items.length)
  }
  const root = createRoot(document.createElement('div'))
  flushSync(() => root.render(createElement(Subscriber)))
  let seq = 0
  for (let index = 0; index < STEPS; index += 1) {
    for (const status of ['started', 'completed'] as const) {
      flushSync(() => {
        controller.receive(
          { threadId: 'thread', event: toolStep(index, status), seq: (seq += 1) },
          () => false,
        )
      })
    }
  }
  flushSync(() => {
    for (const frame of frames.splice(0)) frame(0)
  })
  controller.suspend()
  root.unmount()
  if (commits < 2) throw new Error('the burst was not rendered')
}

describe('structural events for the shown chat', () => {
  bench(`${STEPS} tool steps (started + completed) and one frame`, burst, OPTIONS)
})
