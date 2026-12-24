/**
 * The scripts of the folder in view (package.json, Makefile, pyproject.toml, read by the
 * desktop host), for Run in a terminal's head and in the palette, and the script the palette
 * asks a terminal for.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ProjectScript } from '@yolren/contracts'
import { host, request } from '../host'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const NONE: ProjectScript[] = []
const known = new Map<string, ProjectScript[]>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const tell = () => {
  for (const listener of listeners) listener()
}

async function read(path: string) {
  const { scripts } = await request((id) => ({ type: 'scripts.list', id, path }), 'scripts.listed')
  if (JSON.stringify(known.get(path) ?? NONE) === JSON.stringify(scripts)) return
  known.set(path, scripts)
  tell()
}

/** The scripts of a folder, read again each time they come into view (`shown`). */
export function useScripts(path: string | null, shown: boolean): ProjectScript[] {
  useEffect(() => {
    if (path && shown && host.available) void read(path)
  }, [path, shown])
  return useSyncExternalStore(subscribe, () => (path && known.get(path)) || NONE)
}

/** How long a terminal may take to come into view for a script asked of it. */
const ASKED_MS = 10_000
let asked: { path: string; script: ProjectScript; at: number } | null = null

/** Runs a script in the terminal that comes into view next. */
export function askRun(path: string, script: ProjectScript) {
  asked = { path, script, at: Date.now() }
  tell()
}

/** Draws a terminal again as a script is asked for. */
export const useAsked = () => useSyncExternalStore(subscribe, () => asked)

/** The script asked for in a folder, for the one terminal that takes it. */
export function takeAsked(path: string | null): ProjectScript | undefined {
  if (!asked || asked.path !== path) return undefined
  const { script, at } = asked
  asked = null
  return Date.now() - at < ASKED_MS ? script : undefined
}
