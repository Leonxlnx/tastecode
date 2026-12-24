import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Skill, SkillDiscoveryError, SkillScope } from '@harness/contracts'
import { staysOnThisComputer } from '@harness/proc/network-links'

export const LOCAL_SKILL_CAPABILITIES = {
  inventory: true,
  configure: false,
  install: false,
} as const

const UNREADABLE = 'Skill folder could not be read'

export function userSkillsDir(home = os.homedir()): string {
  return path.join(home, '.agents', 'skills')
}

export function projectSkillsDir(projectPath: string): string {
  return path.join(projectPath, '.agents', 'skills')
}

export async function listLocalSkills(
  projectPath: string,
  options: { userSkillsDir?: string } = {},
): Promise<{ skills: Skill[]; errors: SkillDiscoveryError[] }> {
  const roots: Array<{ dir: string; scope: SkillScope; project?: string }> = [
    { dir: projectSkillsDir(projectPath), scope: 'project', project: projectPath },
    { dir: options.userSkillsDir ?? userSkillsDir(), scope: 'user' },
  ]
  const skills: Skill[] = []
  const errors: SkillDiscoveryError[] = []
  const seen = new Set<string>()

  for (const root of roots) {
    const listed = await listSkillsIn(root.dir, root.scope, root.project)
    errors.push(...listed.errors)
    for (const skill of listed.skills) {
      const key = skillKey(skill)
      if (seen.has(key)) continue
      seen.add(key)
      skills.push(skill)
    }
  }

  return { skills, errors }
}

export function mergeSkills(primary: Skill[], extra: Skill[]): Skill[] {
  const seen = new Set(primary.map(skillKey))
  const merged = [...primary]
  for (const skill of extra) {
    const key = skillKey(skill)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(skill)
  }
  return merged
}

/**
 * `project`: the opened folder these skills came with. A link in it is only followed to a place
 * on this computer; the links in the user's own skill folder are the user's.
 */
export async function listSkillsIn(
  root: string,
  scope: SkillScope,
  project?: string,
): Promise<{ skills: Skill[]; errors: SkillDiscoveryError[] }> {
  const skills: Skill[] = []
  const errors: SkillDiscoveryError[] = []
  const checkLinks = async (location: string) => {
    if (project === undefined || (await staysOnThisComputer(location, project))) return
    throw new Error(UNREADABLE)
  }
  let entries: string[]
  try {
    await checkLinks(root)
    entries = await readdir(root)
  } catch (error) {
    if (isMissing(error)) return { skills, errors }
    errors.push({ path: root, message: message(error) })
    return { skills, errors }
  }

  for (const entry of entries) {
    if (entry.startsWith('.')) continue
    const dir = path.join(root, entry)
    let info: Awaited<ReturnType<typeof stat>>
    try {
      await checkLinks(dir)
      info = await stat(dir)
    } catch (error) {
      if (isMissing(error)) continue
      errors.push({ path: dir, message: message(error) })
      continue
    }
    if (!info.isDirectory()) continue

    const skillFile = path.join(dir, 'SKILL.md')
    let markdown: string
    try {
      await checkLinks(skillFile)
      const file = await stat(skillFile)
      if (!file.isFile()) continue
      markdown = await readFile(skillFile, 'utf8')
    } catch (error) {
      if (isMissing(error)) continue
      errors.push({ path: skillFile, message: message(error) })
      continue
    }

    const frontmatter = parseSkillFrontmatter(markdown)
    const name = skillName(frontmatter.name, entry)
    skills.push({
      id: skillFile,
      name,
      description: frontmatter.description ?? '',
      source: { type: 'folder', path: dir },
      scope,
      enabled: true,
      dependencyErrors: [],
    })
  }

  return { skills, errors }
}

type SkillFrontmatter = {
  name?: string
  description?: string
}

export function parseSkillFrontmatter(markdown: string): SkillFrontmatter {
  // Windows editors and PowerShell 5 save UTF-8 with a byte order mark, which
  // `readFile(…, 'utf8')` keeps in front of the opening fence.
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)
  if (!match) return {}
  const fields: Record<string, string> = {}
  let current: string | undefined
  for (const line of match[1]!.split(/\r?\n/)) {
    // Agent Skills keys such as `allowed-tools` are hyphenated; every top-level key
    // must end the previous field so its nested lines are not folded into it.
    const field = /^([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(line)
    if (field) {
      current = field[1]!
      const value = field[2] ?? ''
      // A block scalar indicator (`>-`, `|`, `|2+`) only introduces the indented lines.
      fields[current] = /^[|>](?:[1-9]?[+-]?|[+-][1-9])$/.test(value) ? '' : unquote(value)
      continue
    }
    if (current && /^\s+\S/.test(line)) {
      const next = line.trim()
      const previous = fields[current]
      fields[current] = previous ? `${previous} ${next}` : next
    }
  }
  const frontmatter: SkillFrontmatter = {}
  if (fields.name) frontmatter.name = fields.name
  if (fields.description) frontmatter.description = fields.description
  return frontmatter
}

export function skillName(frontmatterName: string | undefined, folder: string): string {
  const candidate = frontmatterName?.trim() || folder
  return candidate.length > 0 ? candidate : folder
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const start = value[0]
    const end = value.at(-1)
    if ((start === '"' && end === '"') || (start === "'" && end === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

function skillKey(skill: Skill): string {
  const identity = skill.source.type === 'folder' ? skill.source.path : skill.id
  const resolved = path.resolve(identity)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : UNREADABLE
}
