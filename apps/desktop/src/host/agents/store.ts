/**
 * What Yolren keeps about the agents between runs: which accounts there are, which is in
 * use, and each account's sign-in state and limits as last read (so the
 * window has them at once on the next start). One small file in Yolren's folder, readable
 * only by you. No sign-in is ever in it: those stay with the agents' own tools.
 *
 * An added account's folder is never taken from the file: it's always
 * `<Yolren's folder>/accounts/<agent>-<id>`, worked out from an id of a fixed shape, so a
 * file someone changed can't point removing an account at another folder.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentId, AgentLimit } from '@yolren/contracts'

/** The built-in account's id: the agent's own sign-in on this computer. */
export const BUILT_IN = 'default'

export type KeptAccount = {
  id: string
  signedIn: boolean | null
  email?: string
  plan?: string
  org?: string
  metered?: boolean
  limits: AgentLimit[]
  readAt?: number
}

export type KeptAgent = {
  active: string
  chosen: string
  version?: string
  accounts: KeptAccount[]
}

export type Kept = { agents: Partial<Record<AgentId, KeptAgent>> }

/** Yolren's own folder (`YOLREN_HOME` moves it, for tests). */
export const home = () => process.env['YOLREN_HOME'] || join(homedir(), '.yolren')
const file = () => join(home(), 'agents.json')

const ID = /^[a-z0-9]{8}$/
const validId = (id: unknown): id is string =>
  typeof id === 'string' && (id === BUILT_IN || ID.test(id))

/** An added account's folder. */
export const accountDir = (agent: AgentId, id: string) => join(home(), 'accounts', `${agent}-${id}`)

/** A folder for a new account, made now and open only to you. */
export function newAccount(agent: AgentId): string {
  const id = randomBytes(4).toString('hex')
  mkdirSync(accountDir(agent, id), { recursive: true, mode: 0o700 })
  return id
}

/** Deletes an added account's folder, and nothing else. */
export function deleteAccount(agent: AgentId, id: string) {
  if (!ID.test(id)) return
  rmSync(accountDir(agent, id), { recursive: true, force: true })
}

/** An empty folder to run the tools in, so no project's settings come into a read. */
export function runDir(): string {
  const dir = join(home(), 'run')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

const text = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 200) : '')
const KINDS = new Set(['session', 'week', 'model', 'other'])

function limit(value: unknown): AgentLimit | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const id = text(raw['id'])
  const kind = text(raw['kind'])
  if (!id || !KINDS.has(kind)) return null
  const resets = Number(raw['resetsAt'])
  return {
    id,
    label: text(raw['label']) || id,
    percent: Math.max(0, Math.min(100, Number(raw['percent']) || 0)),
    kind: kind as AgentLimit['kind'],
    ...(Number.isFinite(resets) && resets > 0 ? { resetsAt: resets } : {}),
  }
}

function account(value: unknown): KeptAccount | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (!validId(raw['id'])) return null
  const read = Number(raw['readAt'])
  const limits = Array.isArray(raw['limits']) ? raw['limits'].map(limit) : []
  return {
    id: raw['id'],
    signedIn: typeof raw['signedIn'] === 'boolean' ? raw['signedIn'] : null,
    ...(text(raw['email']) ? { email: text(raw['email']) } : {}),
    ...(text(raw['plan']) ? { plan: text(raw['plan']) } : {}),
    ...(text(raw['org']) ? { org: text(raw['org']) } : {}),
    ...(raw['metered'] === true ? { metered: true } : {}),
    limits: limits.filter((each): each is AgentLimit => each !== null),
    ...(Number.isFinite(read) && read > 0 ? { readAt: read } : {}),
  }
}

/** What was kept, with anything that doesn't have the right shape left out. */
export function load(): Kept {
  const kept: Kept = { agents: {} }
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>
  } catch {
    return kept
  }
  if (!raw || typeof raw !== 'object') return kept
  const agents = (raw['agents'] ?? {}) as Record<string, unknown>
  for (const id of ['claude', 'codex'] as const) {
    const was = agents[id] as Record<string, unknown> | undefined
    if (!was || typeof was !== 'object' || !Array.isArray(was['accounts'])) continue
    const accounts = was['accounts'].map(account).filter((each) => each !== null)
    kept.agents[id] = {
      active: validId(was['active']) ? was['active'] : BUILT_IN,
      chosen: validId(was['chosen']) ? was['chosen'] : BUILT_IN,
      ...(text(was['version']) ? { version: text(was['version']) } : {}),
      accounts,
    }
  }
  return kept
}

/** Codes Windows answers a rename with while another program has the file open for a
    moment (the virus scanner, the search indexer): it goes through once they let go. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * Puts a finished temporary file in place of `file` in one step. On Windows a rename over a
 * file another program has open is refused for a moment, so it's tried again a few times,
 * a little later each time; the temporary file goes if it never takes.
 */
export function replaceFile(temporary: string, file: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temporary, file)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (process.platform !== 'win32' || !BUSY.has(code) || attempt >= 5) {
        rmSync(temporary, { force: true })
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
    }
  }
}

/** Writes it whole, through a temporary file, so a crash never leaves half of it. */
export function save(kept: Kept) {
  try {
    mkdirSync(home(), { recursive: true, mode: 0o700 })
    const temporary = `${file()}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify({ v: 1, ...kept }), { mode: 0o600 })
    replaceFile(temporary, file())
  } catch {
    // Kept in memory; the next change writes again.
  }
}
