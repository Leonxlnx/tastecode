/**
 * TasteCode's: search across Settings (the classic client's "Search across every category").
 * A field at the sidebar's top; while it holds words, the settings whose name or a related word
 * matches stand in the pages' place, in the pages' order. Up and Down move, Enter or a press opens
 * the page and brings the setting into view with the focus ring; Escape brings the pages back.
 * Typing alone never changes the page.
 *
 * The pages are not mounted until opened, so the settings are listed here by the name the page
 * shows. Every page must have an entry (SettingsSearch.test.tsx fails when one has none); a
 * setting whose name is not found on its page still opens the page, on the setting that hides it
 * where the list names one.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react'
import { light as lightRow } from '../menu'
import { shellBridge } from '../shell'
import type { SettingsSection } from '../Settings'
import { SearchIcon } from '../icons'
import { canSendFeedback, useCanSendFeedback } from '../features/feedback/feedback'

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
    { label: 'Close button on tabs', words: 'close tab x cross left right side' },
    {
      label: 'When a chat is done',
      words: 'notify me tell me notifications alerts finished stops off never',
    },
    {
      label: 'When a chat needs you',
      words: 'notify me tell me notifications alerts question approval waits off never',
    },
    {
      label: 'When a chat hits an error',
      words: 'notify me tell me notifications alerts failed stopped usage limit off never',
    },
    {
      label: 'Play a sound',
      words: 'notification sounds alert audio chime mute silent quiet',
      behind: 'When a chat is done',
    },
    {
      label: 'Try a notification',
      words: 'send a test do not disturb focus blocked missing',
      behind: 'When a chat is done',
    },
    { label: 'Model', words: 'new chats default start last used provider' },
    {
      label: 'Effort',
      words: 'new chats default reasoning thinking level start last used',
      behind: 'Model',
    },
    {
      label: 'Permissions',
      words: 'new chats default mode access ask first auto approve full start last used',
    },
    {
      label: 'Where they run',
      words: 'new chats default place local worktree machine folder branch copy',
      behind: 'Model',
    },
    { label: 'Show thinking', words: 'thoughts reasoning steps' },
    { label: 'Voice messages', words: 'microphone audio record speak talk listen' },
    { label: 'Bullet lists as you type', words: 'markdown formatting dashes' },
    { label: 'Saved prompts', words: 'slash templates snippets texts reuse' },
    {
      label: 'Messages while an agent works',
      words: 'queue send now steer busy follow-up interrupt',
    },
    { label: 'Archive quiet chats', words: 'archived chats old days' },
    { label: 'Replay onboarding', words: 'first start welcome steps setup show again' },
  ],
  appearance: [
    { label: 'Appearance', words: 'look style' },
    {
      label: 'Light or dark',
      words: 'appearance theme dark light night system mode color colour look',
    },
    { label: 'Theme', words: 'appearance dark light color colour look high contrast' },
    { label: 'Text size in chats', words: 'chat font reading code small medium large' },
    {
      label: 'Color',
      words: 'colour models picker effort slider ultracode tint violet accent send',
    },
    { label: 'Code font', words: 'monospace typeface letters diff files' },
    {
      label: 'Picture behind the app',
      words:
        'background clouds wallpaper your own image photo backdrop dim blur position start page',
    },
    {
      label: 'Glass',
      words: 'transparent translucent see-through window vibrancy acrylic mica blur sidebar',
      behind: 'Picture behind the app',
    },
    { label: 'Headline', words: 'clock dots braces time greeting new chat home drawing' },
    {
      label: 'Edit the headline',
      words: 'size color words clock editor new chat home',
      behind: 'Headline',
    },
  ],
  accounts: [
    { label: 'Accounts', words: 'plan email address limits claude codex grok which new chats use' },
    { label: 'Sign in', words: 'login log in sign out switch account' },
    { label: 'Add another account', words: 'login new second account work private' },
    { label: 'Rename an account', words: 'name label work private' },
    { label: 'Read limits again', words: 'usage plan refresh quota' },
    {
      label: 'Hand work to your other accounts',
      words: 'subagents sub-agents helpers delegate',
      behind: 'Add another account',
    },
    { label: 'API connections', words: 'api key address endpoint service' },
  ],
  agents: [
    { label: 'Agents', words: 'providers claude codex grok turn on off switch' },
    { label: 'Update all', words: 'updates newer version upgrade claude codex' },
    {
      label: 'Add agents',
      words: 'install provider new agent acp protocol devin gemini copilot kimi qwen goose cline',
    },
    {
      label: 'Say what they’ll do first',
      words: 'replies reply before working short answer tools',
    },
    { label: 'Hand work to your other agents', words: 'subagents sub-agents helpers delegate' },
    {
      label: 'Continue after a restart',
      words: 'chats subagents sub-agents helpers hand work finish resume closed crash update go on',
    },
    { label: 'Let agents use this computer', words: 'computer use screen mouse keyboard control' },
  ],
  memory: [
    {
      label: 'Memory',
      words: 'memories remember remembered always never from now on rules preferences instructions',
    },
    { label: 'Use memory', words: 'remember turn on off switch agents keep' },
    { label: 'New memory', words: 'add remember sentence rule every project' },
  ],
  import: [
    {
      label: 'Import chats',
      words: 'bring in sessions history claude codex existing t3 code projects pins',
    },
    { label: 'All folders', words: 'projects sessions' },
  ],
  models: [{ label: 'In the model picker', words: 'models hide show list choose' }],
  usage: [
    { label: 'Usage', words: 'tokens cost spend quota' },
    { label: 'Your plans', words: 'show limits as used remaining percent quota left reset' },
    { label: 'History', words: 'tokens cost money spend days chart by agent model' },
    { label: 'Numbers look wrong?', words: 'usage rebuild index count again from the start' },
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
    { label: 'Use your chats on your iPhone', words: 'phone access mobile remote pair qr' },
    { label: 'Pair a phone', words: 'code iphone connect' },
    { label: 'On the same Wi-Fi', words: 'home network reach' },
    { label: 'Anywhere else', words: 'tailscale away travel outside internet reach' },
    { label: 'Paired phones', words: 'devices remove' },
  ],
  devices: [
    { label: 'This computer', words: 'device host hosting remote computer network' },
    {
      label: 'Let your other computers use this one',
      words: 'host on this device hosting listen remote server network address port',
    },
    {
      label: 'Make a code for another computer',
      words: 'invite device pair code link computer connect',
      behind: 'Let your other computers use this one',
    },
    {
      label: 'Share a check or an agent',
      words: 'permissions allow remote run tests recipe',
      behind: 'Let your other computers use this one',
    },
    { label: 'Add a check or an agent', words: 'local workflow run test this computer' },
    {
      label: 'Anywhere else',
      words: 'tailscale away travel outside internet reach',
      behind: 'Let your other computers use this one',
    },
    { label: 'Computers you can use', words: 'remote devices targets online offline' },
    { label: 'Enter a code from another computer', words: 'pair link device connect' },
    {
      label: 'Set up a computer without a screen',
      words: 'headless remote worker CLI server terminal SSH',
    },
    {
      label: 'Workflows',
      words: 'steps run other devices daily remote',
      behind: 'Computers you can use',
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
    {
      label: 'Your own browser',
      words: 'chrome edge brave arc connect agents sign-ins playwright',
    },
    { label: 'History', words: 'browsing history pages visited sites opened' },
    { label: 'Chrome extensions', words: 'add-ons unpacked' },
    { label: 'Site permissions', words: 'camera microphone location notifications' },
    { label: 'Browsing data', words: 'cookies cache history' },
    { label: 'Clear browsing data', words: 'cookies cache history sign-ins' },
  ],
  shortcuts: [
    { label: 'Everywhere', words: 'keys hotkeys keyboard shortcut zoom' },
    { label: 'Tabs', words: 'new tab close tab next tab' },
    { label: 'Chat', words: 'send new line stop commands find' },
    { label: 'Sidebar', words: 'choose select several chats all delete rename project' },
    { label: 'Right panel', words: 'files changes tasks terminal browser' },
    { label: 'Files', words: 'go to file save rename find line' },
  ],
  about: [
    { label: 'About', words: 'version' },
    { label: 'Check for updates', words: 'update version upgrade' },
    { label: 'Documentation', words: 'help readme manual' },
    { label: 'Send feedback', words: 'help report bug issue idea' },
    { label: 'What’s new', words: 'changes releases changelog' },
    { label: 'Keep an error log', words: 'diagnostics logs crash debug' },
    { label: 'Open-source licenses', words: 'licences third party' },
    { label: 'Source on GitHub', words: 'code repository' },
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
 * What the words find, grouped by page: the pages with something of that name first, then the ones
 * with only a related word, each in the pages' order. Inside a page a name comes before a related
 * word as well. Pages the app does not show are left out.
 */
export function searchSettings(
  query: string,
  pages: readonly Page[],
  index: Record<SettingsSection, SearchEntry[]> = SEARCH_INDEX,
  feedback = canSendFeedback(),
): Hit[] {
  const phrase = query.trim().toLowerCase()
  const words = tokens(phrase)
  if (words.length === 0) return []
  const groups: { hits: Hit[]; named: boolean }[] = []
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
      if (entry.label === 'Check for updates' && shellBridge()?.testBuild) continue
      if (entry.label === 'Send feedback' && !feedback) continue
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
    if (found[0]) groups.push({ hits: found.map((one) => one.hit), named: found[0].rank > 2 })
  }
  return groups
    .sort((a, b) => Number(b.named) - Number(a.named))
    .flatMap((group) => group.hits)
    .slice(0, 24)
}

const MAC = navigator.userAgent.includes('Mac')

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
      ) ??
      all.find((one) => one.textContent?.trim().startsWith(name)) ??
      // A choice that isn't called like its row says what it is, and what is chosen: "Theme: Dawn".
      all.find((one) => one.getAttribute('aria-label')?.startsWith(`${name}: `))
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

/** A hit is gone to: its page comes up and the setting comes into view. */
const goTo = (hit: Hit, onGo: (section: SettingsSection) => void) => {
  onGo(hit.section)
  if (hit.label !== hit.where) bringUp(hit)
}

/** The row the keys are on, for the field and the list, which are two places of one pop-up. */
let lit = 0
const listeners = new Set<() => void>()
const light = (next: number) => {
  if (next === lit) return
  lit = next
  for (const listener of listeners) listener()
}
const useLit = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => lit,
  )

const LIST = 'yl-settings-found'

const useHits = (query: string, sections: readonly Page[]) =>
  searchSettings(query, sections, SEARCH_INDEX, useCanSendFeedback())

/** The field the words are typed into. */
export function SettingsSearch({
  field,
  query,
  sections,
  results,
  onQuery,
  onGo,
  onEnd,
}: {
  field: RefObject<HTMLInputElement | null>
  query: string
  sections: readonly Page[]
  /** Where the found rows are: the one the arrow keys reach comes into view. */
  results: RefObject<HTMLElement | null>
  onQuery: (query: string) => void
  onGo: (section: SettingsSection) => void
  onEnd: () => void
}) {
  const at = useLit()
  const hits = useHits(query, sections)
  useEffect(() => () => stopLooking(), [])
  const step = (by: number) => {
    if (!hits.length) return
    light((at + by + hits.length) % hits.length)
    requestAnimationFrame(() =>
      results.current
        ?.querySelector('[role="option"][aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' }),
    )
  }
  return (
    <label className="f-set__field">
      <SearchIcon />
      <input
        ref={field}
        type="text"
        role="combobox"
        aria-expanded={query.trim() !== ''}
        aria-controls={LIST}
        aria-autocomplete="list"
        aria-activedescendant={hits[at] ? `${LIST}-${at}` : undefined}
        value={query}
        placeholder="Search"
        aria-label="Search settings"
        size={1}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          light(0)
          onQuery(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            onEnd()
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            step(e.key === 'ArrowDown' ? 1 : -1)
          } else if (e.key === 'Enter' && hits[at]) {
            e.preventDefault()
            goTo(hits[at], onGo)
          }
        }}
      />
      {query === '' && <kbd aria-hidden>{MAC ? '⌘F' : 'Ctrl F'}</kbd>}
    </label>
  )
}

/** What the words found, in the pages' place, each with the icon of the page it is on. */
export function FoundSettings({
  query,
  sections,
  pictureOf,
  onGo,
}: {
  query: string
  sections: readonly Page[]
  pictureOf: (section: SettingsSection) => ReactNode
  onGo: (section: SettingsSection) => void
}) {
  const at = useLit()
  const hits = useHits(query, sections)
  const list = useRef<HTMLDivElement>(null)
  const ground = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    lightRow(ground.current, list.current?.querySelectorAll<HTMLElement>('[role="option"]')[at])
  })
  if (hits.length === 0) return <p className="f-set__none">Nothing called “{query.trim()}”</p>
  return (
    <div className="f-set__found" id={LIST} ref={list} role="listbox" aria-label="Search results">
      <span ref={ground} className="yl-dd__hl" aria-hidden />
      {hits.map((hit, index) => (
        <button
          key={`${hit.section}:${hit.label}`}
          id={`${LIST}-${index}`}
          type="button"
          role="option"
          aria-selected={index === at}
          tabIndex={-1}
          className="f-set__hit"
          onMouseDown={(e) => e.preventDefault()}
          // A move, not an enter: rows scrolling under a resting pointer don't choose.
          onPointerMove={() => light(index)}
          onClick={() => goTo(hit, onGo)}
        >
          {pictureOf(hit.section)}
          <span className="f-set__hit-words">
            <span className="f-set__hit-name">{hit.label}</span>
            {hit.label !== hit.where && <span className="f-set__hit-where">{hit.where}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}
