import type { ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'

type Work = ResultOf<'thread.unsavedWork'>
export function checkoutRisk(work: Work) {
  if (!work.isolated) return 'shared'
  return work.unchecked ? 'unchecked' : work.uncommitted ? 'dirty' : 'clean'
}

/** A clean checkout may have acquired work while the question was on screen. */
export async function deleteChat(link: Connection, threadId: string, confirmed: string) {
  const opening = link.status.get()
  const risk = checkoutRisk(await link.request('thread.unsavedWork', { threadId }))
  if (risk !== confirmed) throw new Error('The checkout changed. Check it again before deleting.')
  const checkLink = () => {
    if (opening.phase !== 'open' || link.status.get() !== opening)
      throw new Error('The connection changed. Check the chat before trying again.')
  }
  checkLink()
  if (risk !== 'shared') {
    await link.request('thread.discardWorktree', {
      threadId,
      ...(risk === 'clean' ? {} : { force: true }),
    })
    checkLink()
  }
  return link.request('thread.delete', { threadId })
}

export async function review(
  link: Connection,
  params: {
    threadId: string
    path: string
    version: string
    decision: 'accept' | 'reject'
    hunkId?: string
  },
) {
  try {
    const { hunkId, ...file } = params
    return hunkId
      ? await link.request('thread.reviewHunk', { ...file, hunkId })
      : await link.request('thread.reviewFile', file)
  } catch (error) {
    if (!(error instanceof Error && /Refresh the diff and try again/i.test(error.message)))
      throw error
    // A replacement diff needs a new human decision, even if the hunk id still exists.
    return { diff: await link.request('thread.diff', { threadId: params.threadId }), stale: true }
  }
}

export function sameFiles(a: string[], b: string[]) {
  if (a.length !== b.length) return false
  const sorted = [...b].sort()
  return [...a].sort().every((path, i) => path === sorted[i])
}
