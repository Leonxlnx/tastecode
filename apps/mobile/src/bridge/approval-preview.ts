import type { ApprovalRequest } from '@harness/contracts'
import { threadParts, type ThreadView } from '../state/thread-model'
import { plainly } from '../view/thread'

// A provider may send the patch on its live step before asking about the path.
// Never borrow another turn's work or guess between concurrent edits to one file.
export function approvalPreview(request: ApprovalRequest, view: ThreadView) {
  if (request.kind !== 'file_change' || !view.activeTurnId) return null
  const items = threadParts(view)?.active ?? view.items
  let match
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.turnId !== view.activeTurnId) break
    if (item.type !== 'file_change' || item.status !== 'started') continue
    if (request.path && item.path !== request.path) continue
    if (item.id === request.id) {
      match = item
      break
    }
    if (!request.path) continue
    if (match) return null
    match = item
  }
  const patch = match?.text
  if (!patch || match?.shortened || patch.length > 64_000) return null
  const start = patch.search(/^@@ /m)
  if (start < 0) return null
  const hunk = patch.slice(start)
  if (!/^[+-]/m.test(hunk) || /^diff --git /m.test(hunk)) return null
  return plainly(hunk)
}
