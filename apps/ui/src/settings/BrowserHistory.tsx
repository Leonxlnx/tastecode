/**
 * Settings › Browser: the pages opened in the Browser, newest first, a day at a time. One is opened
 * again with a press, or forgotten; the few letters typed at the top narrow them down.
 */
import { useState } from 'react'
import { useNow } from '../agents'
import { forgetVisit, forgetVisits, useVisits, type Visit } from '../features/browser/history'
import { askPanel } from '../features/links/open'
import { dayKey, dayText } from '../features/usage/format'
import { GlobeIcon, HistoryIcon } from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import { useEscapeCloses } from './escape'
import { Heading, Sign } from './parts'

/** Shown before "Show more", and how many more each time. */
const FIRST = 8
const MORE = 30

const place = (url: string) => {
  try {
    const { hostname, pathname } = new URL(url)
    return hostname.replace(/^www\./, '') + (pathname === '/' ? '' : pathname)
  } catch {
    return url
  }
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export function BrowserHistory({ onLeave }: { onLeave: () => void }) {
  const visits = useVisits()
  const now = useNow()
  const [query, setQuery] = useState('')
  const [most, setMost] = useState(FIRST)
  const [asking, setAsking] = useState(false)
  useEscapeCloses(asking, () => setAsking(false))
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = visits.filter((one) => {
    const text = `${one.title} ${one.url}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  const shown = found.slice(0, most)
  const today = dayKey(now)
  const year = new Date(now).getFullYear()
  const days: { day: string; visits: Visit[] }[] = []
  for (const visit of shown) {
    const day = dayKey(visit.at)
    if (days.at(-1)?.day !== day) days.push({ day, visits: [] })
    days.at(-1)!.visits.push(visit)
  }
  return (
    <>
      <Heading title="History">
        {visits.length > FIRST && (
          <input
            className="f-set__find"
            type="text"
            placeholder="Find a page"
            aria-label="Find a page"
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setQuery(e.target.value)
              setMost(FIRST)
            }}
          />
        )}
      </Heading>
      <div className="yl-set__sheet f-visits">
        {visits.length === 0 ? (
          <p className="yl-set__loading">
            <Sign>
              <HistoryIcon />
            </Sign>
            Pages you open in the Browser show up here.
          </p>
        ) : found.length === 0 ? (
          <p className="yl-set__loading">
            <Sign>
              <GlobeIcon />
            </Sign>
            No page called “{query.trim()}”
          </p>
        ) : (
          days.map(({ day, visits: of }) => (
            <div key={day} role="group" aria-label={day === today ? 'Today' : dayText(day, year)}>
              <p className="f-visits__day">{day === today ? 'Today' : dayText(day, year)}</p>
              {of.map((visit) => (
                <div key={`${visit.at}:${visit.url}`} className="yl-set__line f-visit">
                  <button
                    type="button"
                    className="yl-set__row"
                    title={visit.title ? `${visit.title}\n${visit.url}` : visit.url}
                    onClick={() => {
                      if (askPanel({ tool: 'browser', url: visit.url })) onLeave()
                    }}
                  >
                    <span className="yl-set__icon">
                      <GlobeIcon />
                    </span>
                    <span className="yl-set__name">{visit.title || place(visit.url)}</span>
                    {visit.title && <span className="f-visit__place">{place(visit.url)}</span>}
                    <span className="yl-set__state">{clock(visit.at)}</span>
                  </button>
                  <button
                    type="button"
                    className="yl-tool f-visit__drop"
                    aria-label={`Forget ${visit.title || place(visit.url)}`}
                    onClick={() => forgetVisit(visit)}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
        {visits.length > 0 && (
          <div className="yl-set__ask f-visits__foot">
            {asking ? (
              <>
                <span>Forget every page you opened? You stay signed in everywhere.</span>
                <button className="yl-set__btn" onClick={() => setAsking(false)}>
                  Cancel
                </button>
                <button
                  className="yl-set__btn"
                  data-ink=""
                  onClick={() => {
                    forgetVisits()
                    setAsking(false)
                  }}
                >
                  Forget all
                </button>
              </>
            ) : (
              <>
                <span>{found.length > most ? `${found.length - most} more` : ''}</span>
                {found.length > most && (
                  <button className="yl-set__btn" onClick={() => setMost(most + MORE)}>
                    Show more
                  </button>
                )}
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Clear history
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}
