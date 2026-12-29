import { expect, it } from 'vitest'
import type { ApprovalRequest, Item } from '@harness/contracts'
import { ThreadModel } from '../state/thread-model'
import { approvalPreview } from './approval-preview'

const request: ApprovalRequest = { kind: 'file_change', path: '/day.md', id: 'a', createdAt: 1 }
const edit: Item = {
  id: 'call',
  createdAt: 1,
  turnId: 'live',
  type: 'file_change',
  status: 'started',
  path: '/day.md',
  text: '--- /dev/null\n+++ b/day.md\n@@ -0,0 +1 @@\n+green',
}
function preview(...items: Item[]) {
  return approvalPreview(request, { ...new ThreadModel().view(), activeTurnId: 'live', items })
}
it('selects the requested file even when a second edit started later', () => {
  expect(preview(edit, { ...edit, id: 'other', path: '/sky.md' })).toBe('@@ -0,0 +1 @@\n+green')
})
it('omits ambiguous, old, completed, empty and oversized patches', () => {
  expect(preview(edit, { ...edit, id: 'second' })).toBeNull()
  expect(preview({ ...edit, turnId: 'previous' })).toBeNull()
  expect(preview({ ...edit, status: 'completed' })).toBeNull()
  expect(preview({ ...edit, text: '@@ -0,0 +0,0 @@' })).toBeNull()
  expect(preview({ ...edit, text: edit.text + 'a'.repeat(65000) })).toBeNull()
})
it('makes hidden characters in a proposed edit visible', () => {
  expect(preview({ ...edit, text: edit.text + '\u202E' })).toContain('<U+202E>')
})
