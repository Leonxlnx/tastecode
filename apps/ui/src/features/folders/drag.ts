/**
 * A folder held in the sidebar: where it would go for where the pointer is, and the pointer's way
 * from the press to the release (ChatList.tsx).
 */
import type { PointerEvent as ReactPointerEvent } from 'react'
import { fitsInto, foldersIn, type Folders } from './tree'

/** What is under the pointer: a folder, and which part of it. */
export type Over = {
  folder: string
  /** Its own row, near its top edge; where it ends; anywhere else on the row; or what is in it. */
  at: 'edge' | 'end' | 'row' | 'inside'
}
/** Where it goes: into a folder, or between those there, before one of them or behind them all.
    `after`: the folder it would stand under, where that is what the pointer says. */
export type Target = { into: string | null; before?: string; after?: string }

/** Nothing where it can't go, or already is. */
export function targetOf(folders: Folders, id: string, over: Over | null): Target | null {
  const held = folders.find((one) => one.id === id)
  const own = held?.parent ?? null
  /** Under this one of its folder. */
  const under = (folder: string, into: string | null): Target | null => {
    const beside = foldersIn(folders, into)
    const next = beside[beside.findIndex((one) => one.id === folder) + 1]
    if (next?.id === id || !fitsInto(folders, id, into)) return null
    return { into, ...(next ? { before: next.id } : {}), after: folder }
  }
  if (!over) {
    if (own !== null) return { into: null }
    const last = foldersIn(folders, null).at(-1)
    return last && last.id !== id ? under(last.id, null) : null
  }
  const folder = folders.find((one) => one.id === over.folder)
  if (!folder || over.folder === id) return null
  const into = folder.parent ?? null
  if (over.at === 'end') return under(folder.id, into)
  if (over.at === 'edge') {
    const beside = foldersIn(folders, into)
    const next = beside[beside.findIndex((one) => one.id === id) + 1]
    if (into === own && next?.id === folder.id) return null
    return fitsInto(folders, id, into) ? { into, before: folder.id } : null
  }
  if (over.folder === own) return null
  return fitsInto(folders, id, over.folder) ? { into: over.folder } : null
}

/** How much of a row is its edge, and how much of an open folder is its end, in pixels. */
const EDGE = 0.3
const END = 8

/** The folder whose box a point is in, and which part of it; nothing at the top of the list. */
export function overAt(area: HTMLElement, x: number, y: number): Over | null {
  const box = area.getBoundingClientRect()
  // Beside the rows is as good as on them: a folder's rows begin further in than the list does.
  const within = Math.max(box.left + 1, Math.min(box.right - 24, x))
  const on = document
    .elementsFromPoint(Math.max(within, box.right - 48), y)
    .find((one) => area.contains(one))
  const folder = on?.closest<HTMLElement>('[data-folder]')
  const id = folder?.dataset['folder']
  if (!folder || id === undefined) return null
  const open = !!folder.querySelector(':scope > .yl-acc[data-open]')
  const row = on!.closest<HTMLElement>('.f-folder__row')
  if (!row || row.parentElement !== folder)
    return { folder: id, at: y > folder.getBoundingClientRect().bottom - END ? 'end' : 'inside' }
  const edge = row.getBoundingClientRect()
  if (y < edge.top + edge.height * EDGE) return { folder: id, at: 'edge' }
  return { folder: id, at: !open && y > edge.bottom - edge.height * EDGE ? 'end' : 'row' }
}

/** The same for a folder that is held: above all of them it is at the first one's edge. */
export function overFolders(area: HTMLElement, x: number, y: number): Over | null {
  const over = overAt(area, x, y)
  const first = over ? null : area.querySelector<HTMLElement>('[data-folder]')
  const id = first?.dataset['folder']
  return first && id !== undefined && y < first.getBoundingClientRect().top
    ? { folder: id, at: 'edge' }
    : over
}

/** Follows a pressed pointer until it is let go, or called off with Escape. */
export function followPointer(
  e: ReactPointerEvent<HTMLElement>,
  way: {
    /** How far it has to go before it is a drag. */
    from: number
    /** At its edges the list scrolls by itself. */
    area: HTMLElement
    edge: number
    start: () => void
    move: (at: { x: number; y: number; dx: number; dy: number }) => void
    end: (cancelled: boolean) => void
  },
) {
  const startX = e.clientX
  const startY = e.clientY
  let pointer = { x: startX, y: startY }
  let held = false
  let frame = 0
  const taken = new AbortController()
  const tell = () => way.move({ ...pointer, dx: pointer.x - startX, dy: pointer.y - startY })
  const scroll = () => {
    const box = way.area.getBoundingClientRect()
    const up = pointer.y - box.top
    const down = box.bottom - pointer.y
    const by = up < way.edge ? -(way.edge - up) / 3 : down < way.edge ? (way.edge - down) / 3 : 0
    if (by) {
      way.area.scrollTop += by
      tell()
    }
    frame = requestAnimationFrame(scroll)
  }
  const stop = (cancelled: boolean) => {
    taken.abort()
    cancelAnimationFrame(frame)
    if (held) way.end(cancelled)
  }
  const on = { signal: taken.signal }
  window.addEventListener(
    'pointermove',
    (ev) => {
      pointer = { x: ev.clientX, y: ev.clientY }
      if (!held) {
        if (Math.hypot(pointer.x - startX, pointer.y - startY) < way.from) return
        held = true
        way.start()
        frame = requestAnimationFrame(scroll)
      }
      tell()
    },
    on,
  )
  window.addEventListener('pointerup', () => stop(false), on)
  window.addEventListener('pointercancel', () => stop(true), on)
  window.addEventListener('blur', () => stop(true), on)
  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key !== 'Escape' || !held) return
      ev.preventDefault()
      ev.stopPropagation()
      stop(true)
    },
    { ...on, capture: true },
  )
}
