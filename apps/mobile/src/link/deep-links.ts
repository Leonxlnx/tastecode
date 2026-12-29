import type { Project } from '../state/projects'

export type Entry = ({ id: string } | { project: string; text: string }) & { computer?: string }

let select: ((key: string) => boolean) | undefined
let current: (() => string | undefined) | undefined
export function routeComputer(
  handler: (key: string) => boolean,
  active?: () => string | undefined,
): void {
  current = active
  select = handler
}

function destination(entry: Entry, key?: string): Entry | undefined {
  if (key === undefined) {
    const computer = current?.()
    return computer ? { ...entry, computer } : entry
  }
  if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key) || !select?.(key)) return
  return { ...entry, computer: key }
}

// Parse the raw route. URL normalization would silently accept dot segments,
// alternate authorities or replacement characters in malformed UTF-8.
export function parseEntry(url: string): Entry | undefined {
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  if (url.length > 16_384 || /[\x00-\x20#\x7f]/.test(url)) return
  try {
    const chat = /^tastecode:\/\/chat\/([^/?]+)(?:\?computer=([A-Za-z0-9_-]+))?$/.exec(url)
    if (chat) {
      const id = decodeURIComponent(chat[1]!)
      if (/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,255}$/.test(id)) return destination({ id }, chat[2])
      return
    }
    const prefix = 'tastecode://new?'
    if (!url.startsWith(prefix)) return
    const values = new Map<string, string>()
    for (const pair of url.slice(prefix.length).split('&')) {
      const split = pair.indexOf('=')
      if (split < 1) return
      const key = pair.slice(0, split)
      if ((key !== 'project' && key !== 'text' && key !== 'computer') || values.has(key)) return
      const value = decodeURIComponent(pair.slice(split + 1).replace(/\+/g, ' '))
      // eslint-disable-next-line no-control-regex -- control characters are what is refused
      if (/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)) return
      values.set(key, value)
    }
    const project = values.get('project')
    const text = values.get('text') ?? ''
    if (!project || project.length > 1024 || /[\t\n]/.test(project) || text.length > 4096) return
    return destination({ project, text }, values.get('computer'))
  } catch {
    return
  }
}

export function knownEntry(entry: Entry, projects: readonly Project[]): boolean {
  if (entry.computer && current && entry.computer !== current()) return false
  return 'id' in entry
    ? projects.some((project) => project.sessions.some((chat) => chat.id === entry.id))
    : projects.some((project) => project.path === entry.project)
}
