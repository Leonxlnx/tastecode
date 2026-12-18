/**
 * TasteCode's: search across Settings (the classic client's "Search across every category",
 * gap 74). A field over the sections; while it holds words, the sections give way to what
 * matches: a section by its name, or a control by its label or a related word, on pages not
 * opened yet too. ↑ ↓ move, Enter or a press opens the page and brings the control into view,
 * focused; Escape clears the words first, and only then closes Settings.
 *
 * The controls are listed here by hand (the pages are not mounted until opened); a row whose
 * label is not found on its page still opens the page.
 */
import { useState, type ReactNode } from 'react'
import type { SettingsSection } from '../Settings'

export type SearchEntry = { section: SettingsSection; label: string; words?: string }

/** Every page's controls worth finding, by the label the page shows. */
export const SEARCH_ENTRIES: SearchEntry[] = [
  { section: 'general', label: 'Appearance', words: 'theme dark light system mode colour' },
  { section: 'general', label: 'Notifications', words: 'notify alert finished needs you' },
  { section: 'general', label: 'Send a test', words: 'notification test' },
  { section: 'general', label: 'Archive', words: 'archived chats days week month' },
  { section: 'general', label: 'Bullet lists as you type', words: 'bullets list formatting' },
  { section: 'general', label: 'While an agent works', words: 'queue send now steer busy' },
  { section: 'appearance', label: 'Animated background', words: 'backdrop background pattern' },
  { section: 'appearance', label: 'Follow the pointer', words: 'mouse background' },
  { section: 'agents', label: 'Add account', words: 'account sign in login' },
  { section: 'agents', label: 'Read limits again', words: 'limits usage refresh plan' },
  { section: 'agents', label: 'Add agents', words: 'install agent provider' },
  { section: 'agents', label: 'Let agents use this computer', words: 'computer use screen mouse' },
  { section: 'models', label: 'Model picker', words: 'models hide show' },
  { section: 'usage', label: 'Usage', words: 'tokens cost spend' },
  { section: 'usage', label: 'Rebuild the index', words: 'usage index' },
  {
    section: 'connections',
    label: 'Every agent’s servers',
    words: 'mcp servers tools connections',
  },
  { section: 'github', label: 'GitHub CLI', words: 'gh sign in account' },
  { section: 'github', label: 'Show drafts', words: 'pull requests draft' },
  { section: 'github', label: 'Only repositories opened here', words: 'pull requests' },
  { section: 'skills', label: 'Every agent’s skills', words: 'skills' },
  { section: 'browser', label: 'Add unpacked extension', words: 'extensions chrome' },
  { section: 'browser', label: 'Site permissions', words: 'camera microphone' },
  { section: 'browser', label: 'Clear browsing data', words: 'cookies sign-ins' },
  { section: 'shortcuts', label: 'Everywhere', words: 'keys hotkeys keyboard shortcut zoom' },
  { section: 'about', label: 'Check for updates', words: 'update version' },
  { section: 'about', label: 'Keep a diagnostics log on this computer', words: 'logs crash' },
  { section: 'about', label: 'Open-source licences', words: 'licenses' },
]

type Hit = { section: SettingsSection; label: string; where: string }

/** What the words find: sections by name first, then controls; every word has to appear. */
export function searchSettings(
  query: string,
  sections: readonly { id: SettingsSection; label: string }[],
  entries: readonly SearchEntry[],
): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const shown = new Map(sections.map((one) => [one.id, one.label]))
  const all = (text: string) => words.every((word) => text.toLowerCase().includes(word))
  const hits: Hit[] = []
  for (const one of sections)
    if (all(one.label)) hits.push({ section: one.id, label: one.label, where: '' })
  for (const entry of entries) {
    const where = shown.get(entry.section)
    if (where === undefined) continue
    if (hits.some((hit) => hit.section === entry.section && hit.label === entry.label)) continue
    if (all(`${entry.label} ${entry.words ?? ''} ${where}`))
      hits.push({ section: entry.section, label: entry.label, where })
  }
  return hits.slice(0, 9)
}

/** Brings the control a hit names into view on its page, once the page has drawn it. */
function bringUp(label: string) {
  let tries = 0
  const look = () => {
    const content = document.querySelector('.yl-set__content')
    const found = content
      ? [...content.querySelectorAll<HTMLElement>('h2, button, label, .yl-set__label')].find(
          (one) => one.textContent?.trim().startsWith(label),
        )
      : undefined
    if (!found) {
      if (++tries < 20) setTimeout(look, 50)
      return
    }
    found.scrollIntoView({ block: 'center' })
    const focusable = found.closest<HTMLElement>('button, label, input') ?? found
    focusable.focus({ preventScroll: true })
  }
  requestAnimationFrame(look)
}

export function SettingsSearch({
  sections,
  onGo,
  children,
}: {
  sections: readonly { id: SettingsSection; label: string }[]
  onGo: (section: SettingsSection) => void
  /** The sections, shown while nothing is typed. */
  children: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const hits = searchSettings(query, sections, SEARCH_ENTRIES)

  const go = (hit: Hit) => {
    setQuery('')
    setAt(0)
    onGo(hit.section)
    if (hit.where) bringUp(hit.label)
  }

  return (
    <>
      <input
        className="yl-np__input yl-set__search"
        value={query}
        placeholder="Search settings"
        aria-label="Search settings"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && query) {
            // The words go first; Settings closes on the next Escape.
            e.preventDefault()
            e.nativeEvent.preventDefault()
            setQuery('')
          } else if (e.key === 'ArrowDown' && hits.length) {
            e.preventDefault()
            setAt((at + 1) % hits.length)
          } else if (e.key === 'ArrowUp' && hits.length) {
            e.preventDefault()
            setAt((at - 1 + hits.length) % hits.length)
          } else if (e.key === 'Enter' && hits[at]) {
            e.preventDefault()
            go(hits[at])
          }
        }}
      />
      {query.trim() === '' ? (
        children
      ) : hits.length === 0 ? (
        <p className="yl-set__hint">Nothing in Settings matches.</p>
      ) : (
        hits.map((hit, index) => (
          <button
            key={`${hit.section}:${hit.label}`}
            className="yl-set__navrow yl-hov"
            aria-current={index === at ? 'true' : undefined}
            onMouseEnter={() => setAt(index)}
            onClick={() => go(hit)}
          >
            {hit.where ? `${hit.where} › ${hit.label}` : hit.label}
          </button>
        ))
      )}
    </>
  )
}
