import type {
  DiffHunk,
  PullRequestDetail,
  PullRequestFile,
  PullRequestListItem,
  PullRequestListResult,
} from '@harness/contracts'
import { choices } from '../state/pull-requests'
import { install, login } from './git'

export function stateOf(d: PullRequestListItem) {
  return d.state === 'MERGED'
    ? 'Merged'
    : d.state === 'CLOSED'
      ? 'Closed'
      : d.isDraft
        ? 'Draft'
        : 'Open'
}

function summary(d: PullRequestListItem) {
  return {
    repository: d.repository,
    number: d.number,
    title: d.title,
    author: d.author.login,
    branch: d.headRefName,
    baseName: d.baseRefName,
    state: stateOf(d),
    local: !!d.localProjectPath,
    group:
      d.state !== 'OPEN'
        ? 'Merged and closed'
        : d.relationship === 'authored'
          ? 'Yours'
          : d.reviewDecision === 'CHANGES_REQUESTED'
            ? 'Waiting for the author'
            : 'Needs your review',
  }
}

export function listView(r: PullRequestListResult) {
  const notice = !r.account.available
    ? install
    : !r.account.authenticated
      ? login
      : r.searchFailed
        ? 'GitHub didn’t answer. Refresh to try again.'
        : r.truncated
          ? 'Showing the most recent pull requests.'
          : undefined
  return {
    notice,
    items: [...r.items]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(summary),
  }
}

export function detailView(d: PullRequestDetail) {
  const comments = [
    ...d.comments.map((c) => ({ author: c.author.login, text: c.body, date: c.createdAt })),
    ...d.reviews
      .filter((r) => r.body.trim())
      .map((r) => ({ author: r.author.login, text: r.body, date: r.submittedAt ?? '' })),
    ...d.reviewThreads.flatMap((t) =>
      t.comments.map((c) => ({
        author: c.author.login,
        text: c.body,
        date: c.createdAt,
        path: t.path,
      })),
    ),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const reviewers = new Map(d.reviewers.map((r) => [r.actor.login, r.state]))
  for (const r of d.requestedReviewers) reviewers.set(r.login, 'REQUESTED')
  return {
    item: summary(d),
    body: d.body,
    head: d.headRefOid,
    base: d.baseRefOid,
    changedFiles: d.changedFiles,
    comments,
    incomplete:
      d.reviewThreadsUnavailable ||
      d.reviewThreadsTruncated ||
      d.reviewThreads.some((t) => t.commentsTruncated),
    reviewers: [...reviewers].map(([name, state]) => ({
      name,
      state: state.toLowerCase().replace(/_/g, ' '),
    })),
    checks: d.checks.map((c) => ({
      name: [c.workflowName, c.name].filter(Boolean).join(' · '),
      state: c.state,
    })),
    status:
      d.state !== 'OPEN'
        ? undefined
        : d.autoMerge
          ? 'Auto-merge is on.'
          : d.mergeable === 'CONFLICTING'
            ? 'Resolve conflicts with ' + d.baseRefName + ' before merging.'
            : d.mergeStateStatus === 'BLOCKED'
              ? 'Waiting for required checks or reviews.'
              : d.mergeStateStatus === 'BEHIND'
                ? 'Its branch is behind ' + d.baseRefName + '.'
                : d.mergeable === 'UNKNOWN'
                  ? 'GitHub is checking whether this can merge. Refresh to check again.'
                  : undefined,
    deletesBranch: d.mergeMethods.deleteBranchOnMerge,
    choices: choices(d).map(({ id, title }) => ({ id, title })),
  }
}

// GitHub sends a unified patch. Use the phone review's line model, including both gutters.
export function patchFile(f: PullRequestFile) {
  const hunks: DiffHunk[] = []
  let oldLine = 0,
    newLine = 0
  for (const line of f.patch?.split('\n') ?? []) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      oldLine = Number(header[1])
      newLine = Number(header[3])
      hunks.push({
        id: String(hunks.length),
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        oldLines: Number(header[2] ?? 1),
        newLines: Number(header[4] ?? 1),
        lines: [],
      })
      continue
    }
    const lines = hunks.at(-1)?.lines
    if (!lines) continue
    const text = line.slice(1)
    if (line.startsWith('+')) lines.push({ kind: 'addition', newLine: newLine++, text })
    else if (line.startsWith('-')) lines.push({ kind: 'deletion', oldLine: oldLine++, text })
    else if (line.startsWith(' '))
      lines.push({ kind: 'context', oldLine: oldLine++, newLine: newLine++, text })
    else if (line.startsWith('\\') && lines.length) lines.at(-1)!.noNewlineAtEnd = true
  }
  return {
    path: f.path,
    previousPath: f.previousPath,
    status: f.status,
    binary: false,
    hunks,
    added: f.additions,
    removed: f.deletions,
  }
}
