import type { MethodName, ParamsOf } from '@harness/contracts'
import { connection, projects } from '../state/app'
import { field, pathsFor, selected } from '../state/git'
import { findSession, isWorking } from '../state/projects'
import { actionFor, checkoutTarget, target } from '../state/pull-requests'
import { changed, checkoutView, fileRows, gitError, pullRequestText } from '../view/git'
import { detailView, listView, patchFile } from '../view/pull-requests'
import type { AreaAction, AreaActions, AreaStart } from './areas'

// A confirmation needs a live checkout, including the read that precedes the write.
function ask<M extends MethodName>(method: M, params: ParamsOf<M>) {
  if (connection.status.get().phase !== 'open')
    throw Error('Reconnect to your computer and try again.')
  return connection.request(method, params).catch((error: unknown) => {
    throw Error(gitError(error))
  })
}

function place(a: AreaAction) {
  const threadId = field(a, 'threadId')
  const entry = findSession(projects.state.get().projects, threadId)
  if (!entry) throw Error('This chat isn’t on the server.')
  const projectPath = entry.project.path
  return {
    request: { projectPath, threadId },
    path: entry.session.worktreePath ?? projectPath,
    working: isWorking(entry.session),
  }
}

// Keep the desktop's last-message prefill across sheets, scoped to this link and checkout.
const recent = new Map<string, { branch?: string; message: string; undo?: string }>()

async function checkout(a: AreaAction) {
  const p = place(a)
  const c = await ask('pullRequests.forCheckout', { ...p.request, refresh: true })
  const view = checkoutView(c)
  const key = JSON.stringify([
    p.path,
    c.branch,
    c.headOid,
    c.repository,
    c.upstream,
    c.target,
    c.defaultBranch,
    c.ahead,
    c.pullRequest?.number,
  ])
  const last = recent.get(p.path)
  return {
    ...view,
    headOid: c.headOid,
    key,
    path: p.path,
    working: p.working,
    last: last?.branch === c.branch ? last : undefined,
  }
}

function confirmation(repo: Awaited<ReturnType<typeof checkout>>, version?: string) {
  if (!repo.branch || repo.headOid === undefined)
    throw Error('Update Syntax on your computer and check the branch again.')
  return { branch: repo.branch, headOid: repo.headOid, version }
}

async function read(a: AreaAction) {
  const p = place(a)
  const [repo, diff] = await Promise.all([checkout(a), ask('workspace.diff', p.request)])
  const version = JSON.stringify([repo.key, diff.threadId, diff.version])
  const files = fileRows(diff, a.files === undefined ? undefined : selected(a))
  return { info: { ...repo, version, files }, diff, p }
}

async function checked(a: AreaAction) {
  const result = await read(a)
  if (result.info.version !== field(a, 'version')) throw Error(changed)
  if (result.p.working) throw Error('Wait until the chat finishes its turn.')
  return result
}

async function branches(a: AreaAction) {
  const { path } = place(a)
  const [{ info }, list] = await Promise.all([read(a), ask('workspace.branches', { path })])
  return {
    ...info,
    branches: list.branches,
    tips: list.tips,
    version: JSON.stringify([info.version, list.tips]),
  }
}

export const actions: AreaActions = {
  'git.status': async (a) => (await read(a)).info,
  'git.branches': branches,
  'git.branch': async (a) => {
    const { p, info, diff } = await read(a)
    const { tips } = await ask('workspace.branches', { path: p.path })
    if (p.working || !tips || JSON.stringify([info.version, tips]) !== a.version)
      throw Error(changed)
    const expectedCheckout = confirmation(info, diff.version)
    const branch = field(a, 'branch')
    if (a.create === true)
      await ask('workspace.createBranch', { ...p.request, branch, expectedCheckout })
    else if (a.create === false && Object.hasOwn(tips, branch))
      await ask('workspace.switchBranch', {
        path: p.path,
        branch,
        expectedCheckout: { ...expectedCheckout, targetOid: tips[branch] },
      })
    else throw Error('Choose a branch.')
    recent.delete(p.path)
    void projects.refresh()
    return { branch }
  },
  'git.draft': async (a) => {
    const { p, diff } = await checked(a)
    return ask('backgroundModel.generateCommitMessage', {
      ...p.request,
      files: pathsFor(diff, selected(a)),
    })
  },
  'git.commit': async (a) => {
    const { p, diff, info } = await checked(a)
    const message = field(a, 'message')
    const made = await ask('workspace.commitFiles', {
      expectedCheckout: confirmation(info, diff.version),
      ...p.request,
      files: pathsFor(diff, selected(a)),
      message,
    })
    recent.set(p.path, { message, branch: made.branch, undo: made.commit })
    return made
  },
  'git.undo': async (a) => {
    const { p, info, diff } = await checked(a)
    const commit = field(a, 'commit')
    const last = recent.get(p.path)
    if (!last || last.undo !== commit || info.headOid !== commit || last.branch !== info.branch)
      throw Error(changed)
    try {
      const undone = await ask('workspace.undoCommit', {
        ...p.request,
        commit,
        expectedCheckout: confirmation(info, diff.version),
      })
      recent.delete(p.path)
      return undone
    } catch (error) {
      // Only a definitive refusal retires Undo. A transient failure can be retried.
      if (/newer commit|pushed already|merge can’t be undone/i.test(gitError(error)))
        delete last.undo
      throw error
    }
  },
  'git.push': async (a) => {
    const repo = await checkout(a)
    if (!repo.push || repo.key !== a.key || repo.destination !== a.destination) throw Error(changed)
    const sent = await ask('workspace.push', {
      ...place(a).request,
      expectedCheckout: confirmation(repo),
    })
    if (repo.last) delete repo.last.undo
    return sent
  },
  'git.checkout': async (a) => {
    const repo = await checkout(a)
    return { ...repo, ...pullRequestText(repo.last?.message ?? '') }
  },
  'git.create': async (a) => {
    const repo = await checkout(a)
    if (!repo.create || repo.key !== a.key || typeof a.draft !== 'boolean') throw Error(changed)
    return ask('pullRequests.create', {
      ...place(a).request,
      ...repo.create,
      expectedCheckout: confirmation(repo),
      title: field(a, 'title'),
      body: field(a, 'body', true),
      draft: a.draft,
    })
  },
  'git.list': async () => listView(await ask('pullRequests.list', { refresh: true })),
  'git.detail': async (a) => {
    const d = await ask('pullRequests.detail', { ...target(a), refresh: true })
    const view = detailView(d)
    const projectPath = d.localProjectPath
    if (!d.checksCheckout || !projectPath || d.state !== 'OPEN') return view
    try {
      const [local, diff] = await Promise.all([
        ask('pullRequests.forCheckout', { projectPath, refresh: true }),
        ask('workspace.diff', { projectPath }),
      ])
      if (!local.branch || !local.headOid || !diff.version || local.headOid === d.headRefOid)
        return view
      return {
        ...view,
        localCheckout: {
          path: projectPath,
          branch: local.branch,
          headOid: local.headOid,
          version: diff.version,
          changes: diff.files.length,
        },
      }
    } catch {
      // A project may be offline. GitHub review remains available.
      return view
    }
  },
  'git.checkoutPull': async (a) => {
    const d = await ask('pullRequests.detail', { ...target(a), refresh: true })
    const params = checkoutTarget(d, a)
    const result = await ask('pullRequests.checkout', params)
    recent.delete(params.path)
    void projects.refresh()
    return result
  },
  'git.files': async (a) => {
    if (typeof a.page !== 'number' || !Number.isInteger(a.page) || a.page < 1 || a.page > 100)
      throw Error('Invalid page.')
    const result = await ask('pullRequests.files', {
      ...target(a),
      expectedHeadOid: field(a, 'head'),
      expectedBaseOid: field(a, 'base'),
      page: a.page,
    })
    return { files: result.files.map(patchFile), more: result.hasMore }
  },
  'git.reviewers': async (a) => {
    const { repository } = target(a)
    const options = await ask('pullRequests.metadataOptions', { repository, refresh: true })
    if (options.unavailable.includes('reviewers')) throw Error('GitHub couldn’t list reviewers.')
    return options.reviewers.map((r) => r.login)
  },
  'git.action': async (a) => {
    const ref = target(a)
    const d = await ask('pullRequests.detail', { ...ref, refresh: true })
    if (!d.checksRevision)
      throw Error('Update Syntax on your computer before changing a pull request.')
    return ask('pullRequests.action', {
      ...ref,
      action: actionFor(d, a),
      expectedRevision: { head: d.headRefOid, base: d.baseRefOid, baseName: d.baseRefName },
    })
  },
}
export const start: AreaStart = () => {
  connection.status.subscribe(() => {
    if (connection.status.get().phase !== 'open') recent.clear()
  })
}
