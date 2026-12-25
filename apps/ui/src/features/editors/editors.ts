/**
 * The code editors on this computer (found by the desktop host, apps/desktop/src/host/editors.ts)
 * and opening a project or a file in one. The one used last comes first everywhere and is the
 * one the key opens; which that was is kept in localStorage.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { EditorInfo, EditorPlace } from '@yolren/contracts'
import { host, request } from '../../host'
import { sayNotice } from '../sidebar/store'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

const MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
export const EDITOR_KEYS = MAC ? '⌘O' : 'Ctrl O'

const KEY = 'yolren.editor'
const lastUsed = (): string | null => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** As the host listed them, and the same with the one used last in front. */
let found: EditorInfo[] = []
let ordered: EditorInfo[] = []
const order = () => {
  const last = lastUsed()
  const next = found.toSorted((a, b) => Number(b.id === last) - Number(a.id === last))
  if (JSON.stringify(next) === JSON.stringify(ordered)) return
  ordered = next
  for (const listener of listeners) listener()
}

let reading: Promise<void> | null = null
function read(): Promise<void> {
  if (!host.available) return Promise.resolve()
  reading ??= request((id) => ({ type: 'editors.list', id }), 'editors.listed').then(
    ({ editors }) => {
      reading = null
      found = editors
      order()
    },
  )
  return reading
}

/** The editors installed, the one used last first; looked for again each time they come into
    view (`shown`), so one installed meanwhile is there. */
export function useEditors(shown = true): EditorInfo[] {
  useEffect(() => {
    if (shown) void read()
  }, [shown])
  return useSyncExternalStore(subscribe, () => ordered)
}

/** Opens a place in an editor, else in the one used last. Says so when it can't. */
export async function openInEditor(place: EditorPlace, editor?: EditorInfo): Promise<void> {
  if (!host.available) return
  if (!editor && ordered.length === 0) await read()
  const chosen = editor ?? ordered[0]
  if (!chosen) return sayNotice('No code editor was found on this computer.')
  const { problem } = await request(
    (id) => ({ type: 'editor.open', id, editor: chosen.id, ...place }),
    'editor.opened',
  )
  if (!problem) {
    try {
      localStorage.setItem(KEY, chosen.id)
    } catch {}
    return order()
  }
  sayNotice(
    problem === 'gone'
      ? place.file
        ? 'That file is no longer there.'
        : 'That folder is no longer there.'
      : problem === 'missing'
        ? `${chosen.name} is no longer installed.`
        : `${chosen.name} didn’t start.`,
  )
  if (problem === 'missing') void read()
}
