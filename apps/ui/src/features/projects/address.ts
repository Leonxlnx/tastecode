/**
 * What a person puts in New project to clone, as the address git takes. They have it in many
 * shapes: `owner/name` from a readme, a page of the repository from the browser's address bar, a
 * whole `git clone …` line from a guide.
 */

import type { ProjectKind } from '../../projectDialog'

/** Hosts whose repositories are always `host/owner/name`: what follows is a page of it. */
const TWO_PARTS = /^(?:www\.)?(github\.com|bitbucket\.org)$/i
const ADDRESS = /^(?:https:\/\/|git@|ssh:\/\/)\S+$/

const PART = /^[\w.-]+$/
const named = (owner: string | undefined, name: string | undefined) =>
  !!owner && !!name && PART.test(owner) && PART.test(name) && !/^\.+$/.test(owner + name)

/** The address, or null while this is none yet. */
export function repoAddress(typed: string): string | null {
  const text = typed
    .trim()
    .replace(/^(?:git\s+clone|gh\s+repo\s+clone)\s+(?:--?[\w-]+(?:=\S+)?\s+)*/i, '')
    .split(/\s+/)[0]!
    .replace(/^(["'])(.*)\1$/, '$2')
  if (!text) return null

  // "github.com/owner/name", as a browser shows it.
  const full = /^(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\//i.test(text)
    ? `https://${text}`
    : text
  if (/^https:\/\//i.test(full)) {
    let url: URL
    try {
      url = new URL(full)
    } catch {
      return null
    }
    const host = TWO_PARTS.exec(url.hostname)?.[1]
    if (!host || url.username) return full
    const [owner, name] = url.pathname.split('/').filter(Boolean)
    return named(owner, name) ? `https://${host.toLowerCase()}/${owner}/${name}` : null
  }
  if (ADDRESS.test(text)) return text

  const [owner, name, ...more] = text.split('/')
  // A folder's path is no repository: "./shop", "~/shop".
  return more.length === 0 && named(owner, name) && !/^[.~]/.test(owner!)
    ? `https://github.com/${owner}/${name}`
    : null
}

/** The folder a clone gets when none is named. */
export const repoName = (address: string) =>
  address
    .replace(/\/+$/, '')
    .split(/[/:]/)
    .pop()
    ?.replace(/\.git$/, '') ?? ''

const HOME = 'yolren.projects.home'
const KIND = 'yolren.projects.kind'

/** Where the person put the last project they made: the next one goes there too. */
export function lastHome(): string {
  try {
    return localStorage.getItem(HOME) ?? ''
  } catch {
    return ''
  }
}

export function keepHome(folder: string) {
  try {
    localStorage.setItem(HOME, folder)
  } catch {
    // Asked again next time.
  }
}

const KINDS: readonly ProjectKind[] = ['empty', 'clone', 'folder']

/** How the person added the last project: New project opens on it. */
export function lastKind(): ProjectKind {
  try {
    const kept = localStorage.getItem(KIND)
    return KINDS.find((kind) => kind === kept) ?? 'empty'
  } catch {
    return 'empty'
  }
}

export function keepKind(kind: ProjectKind) {
  try {
    localStorage.setItem(KIND, kind)
  } catch {
    // Opens on an empty folder next time.
  }
}
