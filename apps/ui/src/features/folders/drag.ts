/**
 * A folder held in the sidebar: where it would go for where the pointer is, and the pointer's way
 * from the press to the release (ChatList.tsx).
 */
import type { PointerEvent as ReactPointerEvent } from 'react'
import { fitsInto, type Folders } from './tree'

/** What is under the pointer: a folder, and which part of it. */
export type Over = {
  folder: string
  /** Its own row, near its top edge; anywhere else on the row; or what is in it. */
  at: 'edge' | 'row' | 'inside'
}
export type Target = { into: string | null; before?: string }

/** Nothing where it can't go, or already is. */
export function targetOf(folders: Folders, id: string, over: Over | null): Target | null {
  if (!over)
    return folders.find((one) => one.id === id)?.parent === undefined ? null : { into: null }
  const folder = folders.find((one) => one.id === over.folder)
  if (!folder || over.folder === id) return null
  const own = folders.find((one) => one.id === id)?.parent ?? null
  if (over.at === 'edge') {
    const into = folder.parent ?? null
    const beside = folders.filter((one) => (one.parent ?? null) === into)
    const next = beside[beside.findIndex((one) => one.id === id) + 1]
    if (into === own && next?.id === folder.id) return null
    return fitsInto(folders, id, into) ? { into, before: folder.id } : null
  }
  if (over.folder === own) return null
  return fitsInto(folders, id, over.folder) ? { into: over.folder } : null
}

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
  const row = on!.closest<HTMLElement>('.f-folder__row')
  if (!row || row.parentElement !== folder) return { folder: id, at: 'inside' }
  const edge = row.getBoundingClientRect()
  return { folder: id, at: y < edge.top + edge.height * 0.3 ? 'edge' : 'row' }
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
