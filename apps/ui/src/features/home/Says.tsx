/**
 * What the dots and the braces say, each phrase a chip of its own that is written in place: what
 * stands over the box says it with every letter. Enter goes on to the next one. Your agent can think
 * of some, too (suggest.ts): what they are to be about is a chip like the others.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useAgents } from '../../agents'
import { PlusIcon, RunningIcon } from '../../icons'
import { useLinger } from '../../linger'
import { CloseIcon } from '../../pages/NavIcons'
import { LONGEST_PHRASE, MOST_PHRASES, PHRASES, phrasesOf, setFace } from './face'
import { shake } from './MakeOne'
import { aboutOf, readSuggesting, stopSuggesting, suggest, useSuggesting } from './suggest'
import { useWhoIsAsked } from './who'
import { WhoAsks } from './WhoAsks'
import { hasBlockedWord } from './words-clean'

export const SUGGEST_FORM = 'f-suggest'

type Row = { id: number; text: string }

let ids = 0
const rowsOf = (all: readonly string[]): Row[] => all.map((text) => ({ id: ids++, text }))
/** What has no place over the box is written here, but never said there. */
const said = (rows: readonly Row[]) =>
  rows.map((one) => one.text.trim()).filter((one) => one && !hasBlockedWord(one))
const alike = (a: readonly string[], b: readonly string[]) => a.join('\n') === b.join('\n')

/** What the agent's phrases are to be about, and who thinks of them. The round button sends it. */
function About({
  about,
  onAbout,
  onSay,
}: {
  about: string
  onAbout: (about: string | null) => void
  onSay: (nth: number) => void
}) {
  const form = useRef<HTMLFormElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const who = useWhoIsAsked()
  const { complete } = useAgents()
  const [note, setNote] = useState('')
  const leave = () => {
    // The caret would be nowhere with the field gone.
    form.current
      ?.closest('.f-home-edit')
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.focus({ preventScroll: true })
    onAbout(null)
  }
  const send = () => {
    const no = hasBlockedWord(about)
      ? 'Not with that word. Say it another way.'
      : !who && complete
        ? 'Choose a model first.'
        : ''
    if (no) {
      setNote(no)
      return shake(form.current)
    }
    suggest(aboutOf(about), onSay)
    leave()
  }
  return (
    <>
      <form
        ref={form}
        id={SUGGEST_FORM}
        className="f-say f-about"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
        onMouseDown={(e) => {
          if ((e.target as Element).closest('button, input')) return
          e.preventDefault()
          field.current?.focus()
        }}
      >
        <span>about</span>
        <input
          ref={field}
          autoFocus
          value={about}
          placeholder="anything"
          maxLength={80}
          aria-label="What the phrases should be about"
          onChange={(e) => {
            setNote('')
            onAbout(e.target.value)
          }}
        />
        <WhoAsks onPicked={() => field.current?.focus({ preventScroll: true })} />
        <button type="button" className="f-corner" aria-label="Never mind" onClick={leave}>
          <CloseIcon size={10} />
        </button>
      </form>
      {note && (
        <p className="f-says__note" data-now="" role="status">
          {note}
        </p>
      )}
    </>
  )
}

export function Says({
  words,
  about,
  onAbout,
  onSay,
}: {
  words: readonly string[]
  /** What the agent is to be asked for; null while it isn't. */
  about: string | null
  onAbout: (about: string | null) => void
  /** Shows the phrase being written, by its place. */
  onSay: (nth: number) => void
}) {
  const [rows, setRows] = useState(() => rowsOf(phrasesOf(words)))
  const own = said(rows)
  // Set from elsewhere: your agent's come after what is there, Reset and another window's instead.
  const shown = own.length ? own : PHRASES
  const all = phrasesOf(words)
  if (!alike(shown, all))
    setRows(
      alike(shown, all.slice(0, shown.length))
        ? [...rows, ...rowsOf(all.slice(shown.length))]
        : rowsOf(all),
    )

  const suggesting = useSuggesting()
  const full = rows.length >= MOST_PHRASES
  const drawn = useLinger(rows, (one) => String(one.id), 200)
  const blocked = rows.some((one) => hasBlockedWord(one.text))

  const list = useRef<HTMLDivElement>(null)
  const next = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (next.current === null) return
    list.current?.querySelector<HTMLElement>(`[data-row='${next.current}'] input`)?.focus()
    next.current = null
  })

  const say = (all: readonly Row[], id: number) => {
    const upTo = said(all.slice(0, all.findIndex((one) => one.id === id) + 1)).length
    if (upTo) onSay(upTo - 1)
  }
  const put = (all: Row[]) => {
    setRows(all)
    readSuggesting()
    if (all.length >= MOST_PHRASES) onAbout(null)
    const now = said(all)
    setFace({ words: alike(now, PHRASES) ? [] : now })
  }
  const add = (after: number) => {
    if (rows.length >= MOST_PHRASES) return
    const row = { id: ids++, text: '' }
    next.current = row.id
    setRows(rows.toSpliced(after + 1, 0, row))
    readSuggesting()
    if (rows.length + 1 >= MOST_PHRASES) onAbout(null)
  }
  const drop = (id: number, to?: number) => {
    const rest = rows.filter((one) => one.id !== id)
    next.current = to ?? null
    if (said(rest).length) put(rest)
    else {
      // With none left it is the app's own again.
      setRows(rowsOf(PHRASES))
      setFace({ words: [] })
    }
  }
  const write = (id: number, text: string) => {
    const at = rows.findIndex((one) => one.id === id)
    // With commas between, as in a list: each its own.
    const [first = '', ...more] = text.split(/[,\n]/)
    const room = MOST_PHRASES - rows.length
    const others = more.slice(0, room).map((one) => ({ id: ids++, text: one.trimStart() }))
    const all = rows.toSpliced(at, 1, { id, text: more.length ? first.trim() : first }, ...others)
    if (others.length) next.current = others.at(-1)!.id
    put(all)
    say(all, others.at(-1)?.id ?? id)
  }

  return (
    <div ref={list} className="f-says" role="group" aria-label="What it says">
      {drawn.map(({ key, item, gone }) => {
        const i = rows.findIndex((one) => one.id === item.id)
        const row = rows[i] ?? item
        // One that goes is only a picture of it: nothing reads or counts it any more.
        if (gone)
          return (
            <span key={key} className="f-say" data-gone="" aria-hidden>
              {row.text}
            </span>
          )
        const no = hasBlockedWord(row.text)
        return (
          <span key={key} className="f-say" data-row={row.id} data-no={no || undefined}>
            <input
              value={row.text}
              placeholder="say something"
              maxLength={LONGEST_PHRASE * 4}
              spellCheck={false}
              aria-label={`Phrase ${i + 1}`}
              onFocus={() => say(rows, row.id)}
              onChange={(e) => write(row.id, e.target.value)}
              onBlur={() => {
                if (!row.text.trim() && rows.length > 1) setRows(rows.filter((one) => one !== row))
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (no) shake(e.currentTarget.parentElement)
                  else if (!row.text.trim() || rows.length >= MOST_PHRASES) e.currentTarget.blur()
                  else add(i)
                } else if (e.key === 'Backspace' && !row.text && rows.length > 1) {
                  e.preventDefault()
                  drop(row.id, rows[i - 1]?.id ?? rows[1]!.id)
                }
              }}
            />
            <button
              type="button"
              className="f-corner"
              tabIndex={-1}
              aria-label={`Remove ${row.text || 'this phrase'}`}
              // The chip keeps its caret until it is gone.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => drop(row.id)}
            >
              <CloseIcon size={10} />
            </button>
          </span>
        )
      })}
      {!full && (
        <button type="button" className="f-says__add" onClick={() => add(rows.length - 1)}>
          <PlusIcon size={12} />
          Add
        </button>
      )}
      {suggesting?.state === 'asking' ? (
        <span className="f-says__asks" role="status">
          <RunningIcon kind="chase" />
          <span>{suggesting.by?.name ?? 'Your agent'} is thinking of some</span>
          <button type="button" className="f-act" onClick={stopSuggesting}>
            Stop
          </button>
        </span>
      ) : full ? null : about !== null ? (
        <About about={about} onAbout={onAbout} onSay={onSay} />
      ) : (
        <button
          type="button"
          className="f-says__add f-says__suggest"
          title="Have your agent think of some"
          onClick={() => {
            readSuggesting()
            onAbout('')
          }}
        >
          Suggest
        </button>
      )}
      {blocked ? (
        <p className="f-says__note" role="status">
          That word stays off your page.
        </p>
      ) : suggesting?.state === 'failed' ? (
        <p className="f-says__note" data-now="" role="alert">
          That didn’t work. {suggesting.problem}
        </p>
      ) : (
        full && (
          <p className="f-says__note" data-now="">
            The list is full. Remove one to add another.
          </p>
        )
      )}
    </div>
  )
}
