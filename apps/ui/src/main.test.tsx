// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'

// The app's start as main.tsx does it, with nothing of the app itself: no page, and so not the
// Settings page either, which is loaded only when it's opened.
const drawn = vi.hoisted(() => ({ read: [] as (string | undefined)[] }))
vi.mock('./App', () => ({
  App: () => {
    drawn.read.push(document.documentElement.dataset['read'])
    return null
  },
}))
vi.mock('./chat/resumeWatch', () => ({ startResumes: () => {} }))
vi.mock('./features/appctl/answer', () => ({ startAppAnswers: () => {} }))
vi.mock('./features/themes/store', () => ({ startThemes: () => {} }))
vi.mock('./features/backdrop/store', () => ({ startBackdrop: () => {} }))
vi.mock('./engine/core/render', () => ({ startRenderMark: () => {} }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

localStorage.setItem('yolren.chat.text', 'large')
const root = document.createElement('div')
root.id = 'root'
document.body.append(root)
// While the file is collected, not inside the test: a cold import waits for the whole graph.
await act(async () => {
  await import('./main')
})

it('has the chat text size you chose on the page before the first thing is drawn', () => {
  expect(drawn.read.length).toBeGreaterThan(0)
  expect(new Set(drawn.read)).toEqual(new Set(['large']))
})
