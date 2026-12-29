import { stateOf } from '../../../ui/src/engine/git/write'
import type { CheckoutPullRequestResult, SessionDiff } from '@harness/contracts'

export const changed = 'The checkout changed. Review the files again before you continue.'
export const install =
  'Install the GitHub CLI (gh) on your computer, then sign in to GitHub in Syntax Settings.'
export const login =
  'On your computer, open Syntax Settings and sign in to GitHub. Then refresh here.'

export function gitError(error: unknown) {
  const text = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  if (/^unknown method\b/i.test(text)) return 'Syntax’s server can’t do this yet.'
  if (
    /Author identity unknown|Please tell me who you are|unable to auto-detect email address|empty ident name/i.test(
      text,
    )
  )
    return 'Git doesn’t know your name and e-mail yet. Set them once in a terminal on your computer, then commit again:\ngit config --global user.name "Your Name"\ngit config --global user.email "you@example.com"'
  return text || 'That didn’t work.'
}

export function pullRequestText(message: string) {
  const [title, ...body] = message.replace(/\r\n?/g, '\n').trim().split('\n')
  return { title: title?.trim() ?? '', body: body.join('\n').trim() }
}

export function checkoutView(c: CheckoutPullRequestResult) {
  const { repository, pullRequest, ahead = 0 } = c
  const state = stateOf(c)
  const { branch } = state
  // Commit and Push needs the destination even when there is no commit to push yet.
  const next = state.push ?? stateOf({ ...c, ahead: ahead + 1 }).push
  const destination =
    branch && next ? (next.upstream ?? (next.remote ?? 'origin') + '/' + branch) : undefined
  const create =
    c.available && repository && state.create
      ? { repository: state.into?.repo ?? repository, base: state.create.base }
      : undefined
  const notice = {
    gh_missing: install,
    signed_out: login,
    no_remote: 'This checkout has no GitHub remote.',
    failed: 'GitHub didn’t answer. Refresh to try again.',
    not_git: 'This folder isn’t a Git repository.',
    no_branch: 'Not on a branch',
    detached: 'Not on a branch',
  }[c.reason ?? 'failed']
  return {
    branch,
    repository,
    destination,
    push: !!state.push,
    create,
    pullRequest,
    notice: c.reason ? notice : undefined,
    ahead,
  }
}

export function fileRows(diff: SessionDiff, selected?: string[]) {
  const kept = selected && new Set(selected)
  return diff.files.map(({ path, previousPath, status }) => ({
    path,
    previousPath,
    status,
    selected: kept?.has(path) ?? true,
  }))
}
