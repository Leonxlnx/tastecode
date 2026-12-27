import { mkdirSync, rmdirSync } from 'node:fs'
import path from 'node:path'

const ADJECTIVES = [
  'amber',
  'azure',
  'brisk',
  'calm',
  'cedar',
  'clear',
  'coral',
  'crisp',
  'dusky',
  'ember',
  'fern',
  'frosty',
  'golden',
  'hazel',
  'ivory',
  'jade',
  'lunar',
  'maple',
  'misty',
  'mossy',
  'olive',
  'pearl',
  'quiet',
  'rapid',
  'rosy',
  'sage',
  'silver',
  'solar',
  'still',
  'sunny',
  'tidal',
  'velvet',
] as const

const NOUNS = [
  'badger',
  'birch',
  'brook',
  'canyon',
  'comet',
  'crane',
  'delta',
  'falcon',
  'finch',
  'fjord',
  'harbor',
  'heron',
  'island',
  'kestrel',
  'lagoon',
  'lark',
  'meadow',
  'otter',
  'pebble',
  'pine',
  'plover',
  'quartz',
  'raven',
  'reef',
  'ridge',
  'river',
  'robin',
  'spruce',
  'summit',
  'valley',
  'willow',
  'wren',
] as const

/** Random tries before a name falls back to a numbered one. */
const RANDOM_ATTEMPTS = 20

/** The local date as YYYY-MM-DD, the day the user sees on their own clock. */
function localDate(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function pick<T>(list: readonly T[], random: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))]!
}

/** Creates `folder` unless it exists already; other failures are thrown. */
function make(folder: string): boolean {
  try {
    mkdirSync(folder)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

/**
 * Make an empty folder for a chat that belongs to no project, named after the
 * day and two random words: `2026-11-01-amber-heron`. An existing folder is
 * never reused, because another chat's files would be in it.
 */
export function createChatFolder(
  root: string,
  options: { now?: Date; random?: () => number } = {},
): string {
  const random = options.random ?? Math.random
  const date = localDate(options.now ?? new Date())
  const name = () => `${date}-${pick(ADJECTIVES, random)}-${pick(NOUNS, random)}`
  mkdirSync(root, { recursive: true })
  const first = name()
  for (let attempt = 0; attempt < RANDOM_ATTEMPTS; attempt += 1) {
    const folder = path.join(root, attempt === 0 ? first : name())
    if (make(folder)) return folder
  }
  for (let number = 2; ; number += 1) {
    const folder = path.join(root, `${first}-${number}`)
    if (make(folder)) return folder
  }
}

/**
 * Takes away a folder createChatFolder made whose chat never started (its start was refused),
 * so no empty project is left behind. Only an empty folder directly in `root` goes: rmdir
 * never takes anything in it.
 */
export function removeEmptyChatFolder(root: string, projectPath: string): boolean {
  if (!isChatFolder(root, projectPath)) return false
  try {
    rmdirSync(projectPath)
    return true
  } catch {
    // Not empty, or gone already: it stays as it is.
    return false
  }
}

/** Whether `projectPath` is one of the folders createChatFolder made in `root`. */
export function isChatFolder(root: string, projectPath: string): boolean {
  return path.dirname(projectPath) === root
}

/**
 * The folders other apps make for a chat that has no project, by what their paths look like. They
 * come along with chats that are brought in.
 */
const BORROWED = [
  // …/scratch-workspaces/<id>/<id>/scratch-2026-12-25-461e7d
  /[\\/]scratch-workspaces[\\/](?:[^\\/]+[\\/])*scratch-\d{4}-\d{2}-\d{2}-[\da-z]+$/i,
  // …/Codex/2026-12-25/fix-the-login
  /[\\/]Codex[\\/]\d{4}-\d{2}-\d{2}[\\/][^\\/]+$/,
]

/**
 * Whether another app made `projectPath` for one chat, as createChatFolder does here. Its chat
 * belongs to no project; the folder itself stays that app's, and is never made again or taken away.
 */
export function isBorrowedChatFolder(projectPath: string): boolean {
  return BORROWED.some((shape) => shape.test(projectPath))
}

/**
 * The project paths that can be repositories: a folder made for a chat without
 * a project is never one, and there can be hundreds of them.
 */
export function repositoryCandidates(root: string, paths: readonly string[]): string[] {
  return paths.filter((projectPath) => !isChatFolder(root, projectPath))
}
