/**
 * Yolren's @ mentions (itsluneri/yolren 9898674, apps/web/src/MentionMenu.tsx, imported as he
 * wrote it): typing @ at a word's start in the chat box lists the project's files in the slash
 * menu's sheet, narrowing as you type; the pick goes in the box as a chip (Composer.tsx) and
 * goes in the message's words as its path in the project (chat/outgoing.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { FileIcon } from './icons'
import { light } from './menu'
import { hangOver, useMoved } from './SlashMenu'
import { glideHeight } from './glide'
import { FILES_CUT, Marked, type Found } from './panel/QuickOpen'

const WIDTH = 420
const LEAVE_MS = 130
const RESIZE = { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

export function MentionMenu({
  open,
  anchor,
  found,
  reading = false,
  cut = false,
  none = false,
  active,
  onActive,
  onPick,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  found: Found[]
  /** The folder's files are being read for the first time. */
  reading?: boolean
  /** Only the first files of the folder are searched: said, and also when none of them fits. */
  cut?: boolean
  /** The chat has no project, so there are no files. */
  none?: boolean
  active: number
  onActive: (at: number) => void
  onPick: (path: string) => void
}) {
  const sheet = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const listHeight = useRef(0)
  const host = anchor.current?.closest<HTMLElement>('.nd') ?? null

  const [shown, setShown] = useState({ found, active, reading })
  if (open && (shown.found !== found || shown.active !== active || shown.reading !== reading))
    setShown({ found, active, reading })
  const [gone, setGone] = useState(!open)
  if (open && gone) setGone(false)
  useEffect(() => {
    if (open) return
    const timer = setTimeout(() => setGone(true), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const box = anchor.current?.getBoundingClientRect()
    const el = sheet.current
    if (!box || !el) return
    hangOver(el, box, WIDTH)
  })
  useLayoutEffect(() => {
    if (!open) return
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${active}"]`)
    light(highlight.current, row)
    row?.scrollIntoView({ block: 'nearest' })
  })

  const moved = useMoved(open)

  const paths = shown.found.map((one) => one.path).join('\n')
  useLayoutEffect(() => {
    const box = scroll.current
    if (!box) {
      listHeight.current = 0
      return
    }
    listHeight.current = glideHeight(box, listHeight.current, RESIZE)
  }, [paths, shown.reading, gone])

  if (!host || gone) return null
  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-slash yl-mention nd-menu"
      role="listbox"
      aria-label="Files"
      data-closing={!open || undefined}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="yl-dd__card yl-slash__card">
        <div ref={scroll} className="yl-slash__list yl-mention__list">
          <span ref={highlight} className="yl-dd__hl" aria-hidden />
          {shown.found.map((one, at) => {
            const nameAt = one.path.lastIndexOf('/') + 1
            return (
              <div
                key={one.path}
                data-at={at}
                className="yl-dd__item yl-qo__row"
                role="option"
                aria-selected={at === shown.active}
                onPointerMove={() => {
                  if (open && at !== active && moved()) onActive(at)
                }}
                onClick={() => open && onPick(one.path)}
              >
                <span className="yl-dd__icon">
                  <FileIcon />
                </span>
                <span className="yl-qo__name">
                  <Marked text={one.path.slice(nameAt)} from={nameAt} marks={one.marks} />
                </span>
                {nameAt > 0 && (
                  <span className="yl-qo__dir">
                    <Marked text={one.path.slice(0, nameAt - 1)} from={0} marks={one.marks} />
                  </span>
                )}
              </div>
            )
          })}
          {shown.found.length === 0 && (
            <div className="yl-mp__empty">
              {none
                ? 'Files are listed here once the chat has a project.'
                : shown.reading
                  ? 'Reading the files…'
                  : 'No file matches.'}
            </div>
          )}
        </div>
      </div>
      <div className="yl-slash__keys" aria-hidden>
        {shown.found.length > 0 && (
          <>
            <span className="yl-slash__key">
              <kbd className="yl-dd__key">↑</kbd>
              <kbd className="yl-dd__key">↓</kbd> Move
            </span>
            <span className="yl-slash__key">
              <kbd className="yl-dd__key">↵</kbd> Add
            </span>
          </>
        )}
        <span className="yl-slash__key">
          <kbd className="yl-dd__key">esc</kbd> Close
        </span>
        {cut && <span className="yl-qo__more">{FILES_CUT}</span>}
      </div>
    </div>,
    host,
  )
}
