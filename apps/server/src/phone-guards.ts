import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { MethodName } from '@harness/contracts'
import type { Store } from './store.js'
import { phonePolicy } from './phone-policy.js'

type PhoneMethod = keyof typeof phonePolicy
const outside = () => Error('Choose a file or folder in this project.')
function inside(root: string, file: string) {
  const relative = path.relative(root, file)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

// A deleted file can still be reviewed. Check its nearest existing parent,
// but never treat a dangling link as a missing file.
async function checkedFile(root: string, name: string) {
  if (name.split(path.sep).includes('..')) throw outside()
  root = path.resolve(root)
  let file = path.resolve(root, name)
  if (!inside(root, file)) throw outside()
  while (file !== root) {
    try {
      await lstat(file)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw outside()
      file = path.dirname(file)
    }
  }
  if (!inside(await realpath(root), await realpath(file))) throw outside()
}

export async function checkPhonePaths(
  method: PhoneMethod,
  params: unknown,
  store: Store,
  resolve: (name: string) => string,
  directory: string,
) {
  const { rule } = phonePolicy[method]
  if (!['project', 'confirmed', 'chatFiles', 'attachments', 'https'].includes(rule)) return
  const p = params as {
    expectedCheckout?: { version?: string; targetOid?: string; headOid?: string }
    expectedHeadOid?: string
    expectedVersion?: string
    expectedRevision?: { head: string }
    action?: { expectedHeadOid?: string }
    projectPath?: string
    workspacePath?: string
    path?: string
    threadId?: string
    setup?: { projectPath?: string }
    attachments?: string[]
    files?: string[]
    paths?: string[]
    seen?: { path: string }[]
    unseen?: string[]
    without?: { path: string }[]
  }
  if (rule === 'confirmed') {
    const expected = p.expectedCheckout
    if (
      (method === 'pullRequests.checkout' && (!p.expectedHeadOid || !expected?.version)) ||
      (method === 'workspace.switchBranch' && !expected?.targetOid) ||
      (method === 'workspace.push' && !expected?.headOid) ||
      (method === 'thread.restore' && !p.expectedVersion) ||
      (method === 'pullRequests.action' &&
        (!p.expectedRevision ||
          (p.action?.expectedHeadOid && p.action.expectedHeadOid !== p.expectedRevision.head))) ||
      (method.startsWith('workspace.') && method !== 'workspace.push' && !expected?.version)
    )
      throw Error('Review the changes again on this phone.')
  }
  const project =
    p.projectPath ??
    p.workspacePath ??
    p.setup?.projectPath ??
    (rule === 'chatFiles' || rule === 'attachments' ? undefined : p.path)
  const chat = p.threadId && store.thread(p.threadId)
  if (project !== undefined) {
    const listed = store.projects().some((row) => row.path === project)
    const checkout =
      method.startsWith('workspace.') &&
      p.path &&
      store.worktrees().some((row) => row.path === project)
    if ((!listed && !checkout) || (chat && chat.projectPath !== project)) throw outside()
  }
  const root = chat ? resolve(chat.worktreePath ?? chat.projectPath) : project && resolve(project)
  if (rule === 'attachments') {
    // A picture is read by its own check (server.ts): only one this chat's messages attached or
    // its replies show, on this computer. Agents save screenshots outside the project, and the
    // phone shows a reply as the desktop does.
    if (method === 'attachments.read') return
    const files = p.attachments ?? []
    if (files.length > 32) throw Error('Attach at most 32 files.')
    for (const file of files) {
      if (!path.isAbsolute(file)) throw outside()
      const base = inside(directory, file) ? directory : root
      if (!base) throw outside()
      await checkedFile(base, file)
    }
    return
  }
  const files = [
    ...(rule === 'chatFiles' && p.path ? [p.path] : []),
    ...(p.files ?? []),
    ...(p.paths ?? []),
    ...(p.unseen ?? []),
    ...(p.seen ?? []).map((row) => row.path),
    ...(p.without ?? []).map((row) => row.path),
  ]
  if (files.length > 5000) throw Error('Select fewer files.')
  if (files.length && !root) throw outside()
  for (const file of files) await checkedFile(root!, file)
}

// Reconnects share a budget. A fresh request ID can never authorize an old
// approval: the orchestrator also consumes the approval or question itself.
export class PhoneRequests {
  // The client may reconnect with a fresh RPC id while the first write runs.
  // Keep only a digest of the target, never the request body or its credentials.
  private consumed = new Set<string>()
  private target(parts: unknown[]) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
  }
  newTurn(threadId: string) {
    this.consumed.delete(this.target(['thread.interrupt', threadId]))
  }
  claim(method: MethodName, input: unknown) {
    if (
      method !== 'workspace.push' &&
      method !== 'workspace.undoCommit' &&
      method !== 'thread.interrupt'
    )
      return
    const p = input as {
      threadId?: string
      projectPath?: string
      expectedCheckout?: { branch: string; headOid: string }
    }
    const key = this.target(
      method === 'thread.interrupt'
        ? [method, p.threadId]
        : [
            method,
            p.projectPath,
            p.threadId,
            p.expectedCheckout?.branch,
            p.expectedCheckout?.headOid,
          ],
    )
    if (this.consumed.has(key)) throw Error('This action was already requested.')
    this.consumed.add(key)
    if (this.consumed.size > 4096) this.consumed.delete(this.consumed.values().next().value!)
    return () => this.consumed.delete(key)
  }
  private devices = new Map<string, number>()
  // A phone restarts its request counter when the app restarts.
  private decisions = new WeakMap<object, Set<string>>()
  begin(link: { deviceId: string }, method: PhoneMethod, id: string) {
    const device = link.deviceId
    const active = this.devices.get(device) ?? 0
    if (active >= 32 || id.length > 256) return
    if (phonePolicy[method].kind === 'decision') {
      const decisions = this.decisions.get(link) ?? new Set<string>()
      const key = method + '/' + id
      if (decisions.has(key)) return
      decisions.add(key)
      if (decisions.size > 1024) decisions.delete(decisions.values().next().value!)
      this.decisions.set(link, decisions)
    }
    this.devices.set(device, active + 1)
    return () => {
      const left = (this.devices.get(device) ?? 0) - 1
      if (left > 0) this.devices.set(device, left)
      else this.devices.delete(device)
    }
  }
  remove(device: string) {
    this.devices.delete(device)
  }
}
