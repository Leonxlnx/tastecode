/**
 * TasteCode's: search across Settings (the classic client's "Search across every category").
 * A field in the title row; while it holds words, a list under it shows the settings whose name
 * or a related word matches, grouped by page. Up and Down move, Enter or a press opens the page
 * and brings the setting into view with the focus ring; Escape clears the words first, and only
 * then does what it did before. Typing alone never changes the page.
 *
 * The pages are not mounted until opened, so the settings are listed here by the name the page
 * shows. Every page must have an entry (SettingsSearch.test.tsx fails when one has none); a
 * setting whose name is not found on its page still opens the page, on the setting that hides it
 * where the list names one.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { glideHeight } from '../glide'
import { useLinger } from '../linger'
import type { SettingsSection } from '../Settings'
import { SearchIcon } from '../icons'

export type SearchEntry = {
  label: string
  words?: string
  /** The setting that decides whether this one is on its page: found instead while it is not. */
  behind?: string
}

/**
 * What each page holds, by the name it shows, and two or three words a person might type
 * instead.
 */
export const SEARCH_INDEX: Record<SettingsSection, SearchEntry[]> = {
  general: [
    { label: 'Close button of a tab', words: 'close tab x cross left right side' },
    { label: 'Show plan limits as', words: 'usage used remaining percent quota left' },
    { label: 'Notifications', words: 'alerts sound finished needs you' },
    { label: 'Tell me when a chat stops', words: 'notifications alerts off never' },
    { label: 'Send a test', words: 'notification try' },
    { label: 'Chats', words: 'composer message' },
    { label: 'Show thinking', words: 'thoughts reasoning steps' },
    { label: 'Bullet lists as you type', words: 'markdown formatting dashes' },
    { label: 'Saved prompts', words: 'slash templates snippets texts reuse' },
    {
      label: 'A message while an agent works',
      words: 'queue send now steer busy follow-up interrupt',
    },
    { label: 'Archive quiet chats', words: 'archived chats old days' },
    { label: 'Welcome steps', words: 'first start onboarding welcome show again intro' },
  ],
  appearance: [
    {
      label: 'Light or dark',
      words: 'appearance theme dark light night system mode color colour look',
    },
    { label: 'Theme', words: 'appearance dark light color colour look high contrast' },
    { label: 'Text size', words: 'chat font reading code small medium large' },
    {
      label: 'Background',
      words: 'wallpaper backdrop gradient animated pattern picture image photo',
      behind: 'New chat page',
    },
    {
      label: 'Gradient',
      words: 'logo right horizon icon colors colours wallpaper framing',
      behind: 'New chat page',
    },
    {
      label: 'Motion',
      words: 'moving animated alive breathes still wallpaper',
      behind: 'New chat page',
    },
    {
      label: 'Behind chats',
      words: 'chat wallpaper gradient quiet background',
      behind: 'New chat page',
    },
    { label: 'Effect', words: 'grain dither drift texture', behind: 'New chat page' },
    {
      label: 'Fine tuning',
      words:
        'pattern style color colour hue saturation speed amount reach detail angle pointer mouse',
      behind: 'New chat page',
    },
  ],
  agents: [
    { label: 'Agents', words: 'accounts providers claude codex grok plan' },
    { label: 'Add account', words: 'sign in login new account' },
    { label: 'Read limits again', words: 'usage plan refresh quota' },
    { label: 'Add agents', words: 'install provider new agent' },
    { label: 'Found on this computer', words: 'detected installed agents' },
    { label: 'Sub-agents', words: 'delegate helpers other agents accounts' },
    { label: 'Use your other agents', words: 'sub-agents helpers delegate' },
    { label: 'Use your other accounts', words: 'sub-agents helpers delegate' },
    { label: 'Go on after a restart', words: 'sub-agents helpers continue resume closed' },
    { label: 'API connections', words: 'api key address endpoint service' },
    { label: 'Computer use', words: 'screen mouse keyboard control' },
    { label: 'Let agents use this computer', words: 'screen mouse control' },
    { label: 'Reply before working', words: 'replies reply first short answer before tools' },
  ],
  import: [
    {
      label: 'Import chats',
      words: 'bring in sessions history claude codex existing t3 code projects pins',
    },
    { label: 'All folders', words: 'projects sessions' },
  ],
  models: [{ label: 'Model picker', words: 'models hide show list choose' }],
  usage: [
    { label: 'Usage', words: 'tokens cost spend quota' },
    { label: 'Count again from the start', words: 'usage rebuild index numbers wrong' },
  ],
  connections: [
    { label: 'Connections', words: 'mcp servers tools services' },
    { label: 'Add a connection', words: 'mcp server new tool connect' },
  ],
  github: [
    { label: 'GitHub', words: 'gh cli sign in account git' },
    { label: 'Pull requests', words: 'prs review' },
    { label: 'Show drafts', words: 'pull requests draft' },
    { label: 'Only from your projects', words: 'pull requests repositories folders hide' },
  ],
  phone: [
    { label: 'Phone access', words: 'iphone mobile remote pair qr' },
    { label: 'Pair a phone', words: 'code iphone connect' },
    { label: 'Paired phones', words: 'devices remove' },
  ],
  devices: [
    { label: 'This device', words: 'host hosting listen remote computer network address port' },
    { label: 'Host on this device', words: 'listen remote server network address port' },
    {
      label: 'Invite a device',
      words: 'pair code link computer connect',
      behind: 'Host on this device',
    },
    {
      label: 'Share a check or an agent',
      words: 'permissions allow remote run tests recipe',
      behind: 'Host on this device',
    },
    { label: 'Add a check or an agent', words: 'local workflow run test this computer' },
    { label: 'Devices you can use', words: 'remote computers targets online offline' },
    { label: 'Link to a device', words: 'pair code enter computer connect' },
    {
      label: 'Set up a computer without a screen',
      words: 'headless remote worker CLI server terminal SSH',
    },
    {
      label: 'Workflows',
      words: 'steps run other devices daily remote',
      behind: 'Devices you can use',
    },
  ],
  skills: [
    { label: 'Skills', words: 'commands instructions' },
    { label: 'Install from a folder', words: 'skill SKILL.md add' },
    { label: 'Included with', words: 'built-in bundled skills' },
  ],
  schedules: [
    { label: 'Schedules', words: 'scheduled automatic timer repeat daily cron' },
    { label: 'New schedule', words: 'chat start by itself time later steps workflow webhook' },
  ],
  browser: [
    { label: 'Extensions', words: 'add-ons chrome unpacked' },
    { label: 'Site permissions', words: 'camera microphone location notifications' },
    { label: 'Browsing data', words: 'cookies cache history' },
    { label: 'Clear browsing data', words: 'cookies cache history sign-ins' },
  ],
  shortcuts: [
    { label: 'Everywhere', words: 'keys hotkeys keyboard shortcut zoom' },
    { label: 'Tabs', words: 'new tab close tab next tab' },
    { label: 'Chat', words: 'send new line stop commands find' },
    { label: 'Right panel', words: 'files changes terminal browser' },
    { label: 'Files', words: 'go to file save rename find line' },
  ],
  about: [
    { label: 'About', words: 'version' },
    { label: 'Check for updates', words: 'update version upgrade' },
    { label: 'Keep an error log', words: 'diagnostics logs crash debug' },
    { label: 'Open its folder', words: 'diagnostics error logs crash' },
    { label: 'Open-source licenses', words: 'licences third party' },
    { label: 'Source', words: 'code github' },
  ],
}

export type Hit = { section: SettingsSection; label: string; where: string; behind?: string }
type Page = { id: SettingsSection; label: string }

const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}.]+/u)
    .filter(Boolean)

/** How well a text answers the words; 0 is no match. Every word has to start a word of it. */
function score(words: string[], phrase: string, text: string): number {
  const found = tokens(text)
  if (!words.every((word) => found.some((one) => one.startsWith(word)))) return 0
  return text.toLowerCase().includes(phrase) ? 2 : 1
}

/**
 * What the words find, grouped by page in the pages' order; inside a page the best match comes
 * first (a name before a related word). Pages the app does not show are left out.
 */
export function searchSettings(
  query: string,
  pages: readonly Page[],
  index: Record<SettingsSection, SearchEntry[]> = SEARCH_INDEX,
): Hit[] {
  const phrase = query.trim().toLowerCase()
  const words = tokens(phrase)
  if (words.length === 0) return []
  const hits: Hit[] = []
  for (const page of pages) {
    const found: { hit: Hit; rank: number }[] = []
    const about = (index[page.id] ?? []).find((entry) => entry.label === page.label)?.words ?? ''
    const own = Math.max(
      score(words, phrase, page.label),
      Math.min(1, score(words, phrase, `${about} ${page.label}`)),
    )
    if (own > 0)
      found.push({ hit: { section: page.id, label: page.label, where: page.label }, rank: own + 2 })
    for (const entry of index[page.id] ?? []) {
      if (entry.label === page.label) continue
      const named = score(words, phrase, entry.label)
      const rank =
        named > 0 ? named + 2 : score(words, phrase, `${entry.words ?? ''} ${page.label}`)
      const { label, behind } = entry
      if (rank > 0)
        found.push({
          hit: { section: page.id, label, where: page.label, ...(behind && { behind }) },
          rank,
        })
    }
    found.sort((a, b) => b.rank - a.rank)
    hits.push(...found.map((one) => one.hit))
  }
  return hits.slice(0, 24)
}

const FOCUSABLE = 'button, input, select, textarea, a[href]'

/**
 * Brings the setting a hit names into view on its page. The page may still be drawing (a page
 * loads its own parts, and an element can be replaced), so the element is looked for until it
 * is the same one for a moment; then it is scrolled to, focused and ringed.
 */
let stopLooking = () => {}

/** A page that is drawn by then does not have the setting: the one that hides it comes up. */
const GIVEN_UP = 9

function bringUp({ label, behind }: Pick<Hit, 'label' | 'behind'>) {
  stopLooking()
  let over = false
  stopLooking = () => (over = true)
  let tries = 0
  let steady = 0
  let last: HTMLElement | undefined
  const look = () => {
    if (over) return
    const content = document.querySelector<HTMLElement>('.yl-set__content')
    const all = content
      ? [
          ...content.querySelectorAll<HTMLElement>(
            'h2, button, label, [aria-label], .yl-set__label, .yl-set__name, .yl-set__keyrow',
          ),
        ]
      : []
    const called = (name: string) =>
      all.find(
        (one) => one.textContent?.trim() === name || one.getAttribute('aria-label') === name,
      ) ?? all.find((one) => one.textContent?.trim().startsWith(name))
    const found = called(label) ?? (behind && tries >= GIVEN_UP ? called(behind) : undefined)
    if (found && found === last) steady += 1
    else steady = 0
    last = found
    if (found && steady >= 2) {
      const own = found.closest<HTMLElement>(FOCUSABLE)
      const mark = own && content?.contains(own) ? own : found
      if (mark === found && !found.matches(FOCUSABLE)) found.tabIndex = -1
      mark.scrollIntoView({ block: 'center' })
      mark.focus({ preventScroll: true })
      // The page's own ring shows for keys only; a press gets the same ring for a moment.
      mark.dataset.found = ''
      setTimeout(() => delete mark.dataset.found, 2200)
      return
    }
    if (++tries < 40) setTimeout(look, 60)
  }
  requestAnimationFrame(look)
}

const NONE: string[] = []
/** --dur-popup-out. */
const GONE_MS = 110
const RESIZE: KeyframeAnimationOptions = { duration: 180, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

export function SettingsSearch({
  sections,
  onGo,
}: {
  sections: readonly Page[]
  onGo: (section: SettingsSection) => void
}) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [open, setOpen] = useState(false)
  const list = useId()
  useEffect(() => () => stopLooking(), [])
  const box = useRef<HTMLDivElement>(null)
  const found = useRef<HTMLDivElement>(null)
  const byKeys = useRef(false)
  // The list scrolls inside itself: the row the arrow keys reach comes into view, with the
  // page's name over it when it's that page's first.
  useLayoutEffect(() => {
    if (byKeys.current) found.current?.children[at]?.scrollIntoView({ block: 'nearest' })
    byKeys.current = false
  })
  const hits = searchSettings(query, sections)
  const showing = open && query.trim() !== ''
  // As it goes, with the field empty already, it is what it last was.
  const [last, setLast] = useState('')
  if (showing && last !== query) setLast(query)
  const card = useLinger(showing ? ['found'] : NONE, String, GONE_MS)[0]
  const rows = showing ? hits : card ? searchSettings(last, sections) : hits
  const height = useRef(0)
  useLayoutEffect(() => {
    const list = found.current
    height.current = list && showing ? glideHeight(list, height.current, RESIZE) : 0
  }, [query, showing])

  const go = (hit: Hit) => {
    setQuery('')
    setOpen(false)
    onGo(hit.section)
    if (hit.label !== hit.where) bringUp(hit)
  }

  return (
    <div
      className="yl-set__find"
      ref={box}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <SearchIcon />
      <input
        className="yl-set__search"
        type="text"
        role="combobox"
        aria-expanded={showing}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={showing && hits[at] ? `${list}-${at}` : undefined}
        value={query}
        placeholder="Search settings"
        aria-label="Search settings"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setQuery(e.target.value)
          setAt(0)
          setOpen(true)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape' && query) {
            // The words go first; what Escape did before comes on the next press.
            e.preventDefault()
            e.nativeEvent.preventDefault()
            setQuery('')
            setAt(0)
          } else if (e.key === 'ArrowDown' && hits.length) {
            e.preventDefault()
            setOpen(true)
            byKeys.current = true
            setAt((at + 1) % hits.length)
          } else if (e.key === 'ArrowUp' && hits.length) {
            e.preventDefault()
            setOpen(true)
            byKeys.current = true
            setAt((at - 1 + hits.length) % hits.length)
          } else if (e.key === 'Enter' && hits[at]) {
            e.preventDefault()
            go(hits[at])
          }
        }}
      />
      {card && (
        <div
          ref={found}
          className="yl-set__found"
          data-gone={card.gone || undefined}
          inert={card.gone}
          id={list}
          role="listbox"
          aria-label="Search results"
        >
          {rows.length === 0 ? (
            <p className="yl-set__hint">Nothing in Settings matches.</p>
          ) : (
            rows.map((hit, index) => (
              <div key={`${hit.section}:${hit.label}`} role="presentation">
                {(index === 0 || rows[index - 1]?.section !== hit.section) && (
                  <div className="yl-set__group">{hit.where}</div>
                )}
                <button
                  id={`${list}-${index}`}
                  role="option"
                  aria-selected={index === at}
                  tabIndex={-1}
                  className="yl-set__navrow yl-hov"
                  aria-current={index === at ? 'true' : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  // A move, not an enter: rows scrolling under a resting pointer don't choose.
                  onPointerMove={() => {
                    if (index !== at) setAt(index)
                  }}
                  onClick={() => go(hit)}
                >
                  {hit.label}
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
