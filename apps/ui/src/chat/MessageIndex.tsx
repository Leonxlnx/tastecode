/**
 * The chat's index: the messages you sent, each with when and how its answer went, in the
 * palette's sheet (Palette.tsx's look, not a new one). Type to filter, arrows and Enter to go
 * to one (the chat's view puts it at its top: navigator.ts, ChatView), Escape to close.
 *
 * It lists what the chat store holds; a long chat's earlier turns are asked for when it opens,
 * as Find does. While it's open the list is worked out again only when the number of items or
 * the chat's state changes, not on each streamed piece of an answer.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { age } from '../when'
import { YouIcon, SearchIcon } from '../icons'
import { light } from '../menu'
import { olderChat, useChat, useSummary } from './store'
import { askJump, closeIndex, marksOf, useIndexOpen, type Answer, type Mark } from './navigator'

const ANSWER: Record<Answer, string> = {
  working: 'Working',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
}

/** Draws the index while it's open for a chat (NewDesign mounts this once). */
export function MessageIndexHost() {
  const open = useIndexOpen()
  if (!open) return null
  return <MessageIndex key={open.run} chat={open.chat} closing={open.closing} />
}

function MessageIndex({ chat, closing }: { chat: string; closing: boolean }) {
  const data = useChat(chat)
  const summary = useSummary(chat)
  const working = summary?.state === 'running' || summary?.state === 'waiting'
  const older = data.info?.older === true
  // Worked out again by the number of items and the chat's state only: see above.
  const key = `${data.items.length}:${working}`
  const [kept, setKept] = useState<{ key: string; marks: Mark[] } | null>(null)
  let marks = kept?.marks ?? []
  if (kept?.key !== key) {
    marks = marksOf(data.items, working)
    setKept({ key, marks })
  }
  const [query, setQuery] = useState('')
  const [lit, setLit] = useState(-1)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  const [now] = useState(() => Date.now())

  useEffect(() => {
    field.current?.focus()
  }, [])
  useEffect(() => {
    if (older) olderChat(chat, true)
  }, [older, chat])

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  // Newest first: the message you're most likely after is a recent one.
  const shown = marks
    .filter((mark) => terms.every((term) => mark.words.toLowerCase().includes(term)))
    .reverse()
  const current = Math.min(lit < 0 ? 0 : lit, Math.max(0, shown.length - 1))

  useLayoutEffect(() => {
    const row = list.current?.querySelectorAll<HTMLElement>('[data-row]')[current]
    light(highlight.current, row)
    row?.scrollIntoView?.({ block: 'nearest' })
  })

  const leave = () => {
    closeIndex()
    before?.focus({ preventScroll: true })
  }
  const pick = (at: number) => {
    const mark = shown[at]
    if (!mark) return
    leave()
    askJump(chat, mark.id)
  }

  return (
    <>
      <div
        className="yl-pal__scrim"
        data-closing={closing || undefined}
        aria-hidden
        onMouseDown={(e) => {
          e.preventDefault()
          leave()
        }}
      />
      <div
        className="yl-dd yl-pal"
        data-closing={closing || undefined}
        role="dialog"
        aria-label="Your messages"
        onBlur={(e) => {
          if (closing || !document.hasFocus()) return
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) closeIndex()
        }}
      >
        <div className="yl-dd__card">
          <label className="yl-mp__search">
            <span className="yl-dd__icon">
              <SearchIcon size={14} />
            </span>
            <input
              ref={field}
              className="yl-mp__input"
              value={query}
              placeholder="Filter your messages"
              role="combobox"
              aria-expanded
              aria-controls="yl-index-list"
              aria-activedescendant={shown.length ? `yl-index-${current}` : undefined}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value)
                setLit(0)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const by = e.key === 'ArrowDown' ? 1 : -1
                  setLit((current + by + shown.length) % Math.max(1, shown.length))
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  pick(current)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  if (query) setQuery('')
                  else leave()
                } else if (e.key === 'Tab') {
                  e.preventDefault()
                  leave()
                }
              }}
            />
          </label>
          <div className="yl-mp__view yl-pal__view">
            <div ref={list} id="yl-index-list" role="listbox" className="yl-mp__list">
              <span ref={highlight} className="yl-dd__hl" aria-hidden />
              {shown.map((mark, i) => (
                <div
                  key={mark.id}
                  id={`yl-index-${i}`}
                  role="option"
                  aria-selected={i === current}
                  className="yl-dd__item yl-pal__row"
                  data-row
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== current && setLit(i)}
                  onClick={() => pick(i)}
                >
                  <span className="yl-dd__icon">
                    <YouIcon />
                  </span>
                  <span className="yl-pal__label">{mark.words || 'Image or file'}</span>
                  <span className="yl-pal__detail">
                    {mark.answer
                      ? `${ANSWER[mark.answer]} · ${age(mark.at, now)}`
                      : age(mark.at, now)}
                  </span>
                </div>
              ))}
              {!shown.length && (
                <div className="yl-mp__empty">
                  {marks.length ? `Nothing matches “${query.trim()}”` : 'No messages yet'}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="yl-slash__keys">
          {shown.length > 0 && (
            <>
              <span className="yl-slash__key">
                <kbd className="yl-dd__key">↑</kbd>
                <kbd className="yl-dd__key">↓</kbd> Move
              </span>
              <span className="yl-slash__key">
                <kbd className="yl-dd__key">↵</kbd> Go to
              </span>
            </>
          )}
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">esc</kbd> Close
          </span>
        </div>
      </div>
    </>
  )
}
