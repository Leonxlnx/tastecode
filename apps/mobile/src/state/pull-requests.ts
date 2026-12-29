import type { PullRequestAction, PullRequestDetail } from '@harness/contracts'
import type { AreaAction } from '../bridge/areas'
import { field } from './git'

export function target(a: AreaAction) {
  const repository = field(a, 'repository')
  const number = a.number
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
    repository.split('/').some((s) => s === '.' || s === '..') ||
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < 1
  )
    throw Error('That isn’t a pull request.')
  return { repository, number }
}

// A confirmation belongs to the project and revision on the detail screen.
// Never replace these fields with fresh values after the person taps Check Out.
export function checkoutTarget(d: PullRequestDetail, a: AreaAction) {
  const path = field(a, 'path')
  const expectedHeadOid = field(a, 'head')
  if (
    !d.checksCheckout ||
    d.state !== 'OPEN' ||
    d.localProjectPath !== path ||
    d.headRefOid !== expectedHeadOid
  )
    throw Error('The pull request changed. Refresh and check it again.')
  return {
    ...target(a),
    path,
    expectedHeadOid,
    expectedCheckout: {
      branch: field(a, 'branch'),
      headOid: field(a, 'headOid'),
      version: field(a, 'version'),
    },
  }
}

type Choice = { id: string; title: string; action?: PullRequestAction }
export function choices(d: PullRequestDetail): Choice[] {
  const list: Choice[] = [{ id: 'comment', title: 'Comment' }]
  const write = d.permissions.canPush
  const edit = write || d.relationship === 'authored'
  if (d.state === 'CLOSED' && edit)
    list.push({ id: 'reopen', title: 'Reopen', action: { type: 'reopen' } })
  if (d.state !== 'OPEN') return list
  const status = d.mergeStateStatus?.toUpperCase()
  if (write && !d.isDraft) {
    if (d.autoMerge)
      list.push({
        id: 'disable',
        title: 'Turn Off Auto-Merge',
        action: { type: 'disable_auto_merge' },
      })
    else if (d.mergeable !== 'CONFLICTING' && status !== 'DIRTY') {
      const auto = status === 'BLOCKED' || status === 'BEHIND'
      const names = { merge: 'Merge', squash: 'Squash and Merge', rebase: 'Rebase and Merge' }
      for (const method of ['merge', 'squash', 'rebase'] as const) {
        if (!d.mergeMethods[method]) continue
        const expectedHeadOid = d.headRefOid
        if (auto)
          list.push({
            id: 'auto-' + method,
            title: names[method] + ' When Ready',
            action: { type: 'enable_auto_merge', method, expectedHeadOid },
          })
        else if (d.mergeable === 'MERGEABLE' && status !== 'UNKNOWN')
          list.push({
            id: method,
            title: names[method],
            action: { type: 'merge', method, deleteBranch: false, expectedHeadOid },
          })
      }
    }
  }
  if (write) list.push({ id: 'reviewers', title: 'Reviewers' })
  if (edit) {
    list.push({
      id: 'draft',
      title: d.isDraft ? 'Ready for Review' : 'Convert to Draft',
      action: { type: 'set_draft', draft: !d.isDraft },
    })
    if (status === 'BEHIND' && d.mergeable !== 'CONFLICTING')
      list.push({
        id: 'update',
        title: 'Update Branch',
        action: { type: 'update_branch', rebase: false },
      })
    list.push({ id: 'close', title: 'Close Pull Request', action: { type: 'close' } })
  }
  return list
}

export function actionFor(d: PullRequestDetail, a: AreaAction): PullRequestAction {
  const choice = choices(d).find((c) => c.id === a.choice)
  if (!choice || a.head !== d.headRefOid || a.base !== d.baseRefOid || a.baseName !== d.baseRefName)
    throw Error('The pull request changed. Refresh and check it again.')
  if (choice.action) return choice.action
  if (choice.id === 'comment') return { type: 'comment', body: field(a, 'text') }
  const login = field(a, 'text')
  const remove = d.requestedReviewers.some((r) => r.login === login)
  if (remove !== a.remove) throw Error('The reviewers changed. Refresh and check them again.')
  return {
    type: 'update_metadata',
    addReviewers: remove ? [] : [login],
    removeReviewers: remove ? [login] : [],
    addAssignees: [],
    removeAssignees: [],
    addLabels: [],
    removeLabels: [],
  }
}
