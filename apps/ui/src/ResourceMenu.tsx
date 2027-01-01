/**
 * Everything the agent can be handed by name, from `$`: its skills, its MCP servers and, as you
 * type, its servers' tools. Typing `$` at a word's start in the chat box lists them for the
 * folder in their groups, those used last first; typing on narrows over all of them, the best
 * match on top (features/composer/match.ts). Of many skills the first few stand there, so the
 * servers show at once; one row brings the rest. It's the slash menu's sheet and card
 * (SlashMenu.tsx). The keys stay in the box: ↑ ↓ move, Enter or Tab puts the pick in the
 * message in place of what's typed, as the words it stands for and a space, which the box then
 * draws as a chip (features/composer/pick-chip.tsx). Escape closes it for what's typed.
 *
 * One that can't be used now says why, and picking it does the one thing that helps: signs in,
 * turns it on, starts it again, or opens its page in Settings. With nothing to list, or nothing
 * by that name, it says so and leads to where one is added. One already in the message isn't
 * listed again.
 *
 * The lists come from TasteCode's server through the engine (features/composer/resources.ts).
 * A typed `@` lists the project's files instead (MentionMenu.tsx). It listens to the box itself
 * (its input, keys and blur), so the box only mounts it.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ChatCommand } from '@yolren/contracts'
import { SlashMenu, type MenuKind, type MenuRow } from './SlashMenu'
import { askResources, useResources } from './features/composer/resources'
import {
  BY_WHAT,
  foldOf,
  GROUPS,
  pickRows,
  restText,
  triggerAt,
  type Row,
} from './features/composer/match'
import { learn, markFor, usedLately } from './features/composer/picks'
import { spellings, tokenFor, tokensIn } from './features/composer/tokens'
import { insertPick } from './features/composer/pick-chip'
import { SIGN_IN_FAILED } from './engine/mcp/words'
import { keepAgent, openPage, serverDo } from './features/mcp/store'
import { MoreIcon, PlugIcon, PlusIcon, RunningIcon, ToolIcon } from './icons'
import { caretAt, selectionIn, textAround } from './message'
import { ProviderLogo } from './ProviderLogo'
import { askSettings } from './settingsAsk'

const WIDTH = 440
const NONE: readonly ChatCommand[] = []

/** What helps with one that can't be used, as its row offers it. */
const STEPS = { signIn: 'Sign in', turnOn: 'Turn on', reconnect: 'Reconnect' } as const
const DOES = {
  signIn: 'Opens its sign-in page',
  turnOn: 'Turns it on in this project',
  reconnect: 'Connects it again',
} as const

/** With nothing to list: where one is added, in the list's place. */
const ADD = [
  { id: 'add-skill', name: 'Add a skill', page: 'skills', icon: ToolIcon },
  { id: 'add-server', name: 'Add an MCP server', page: 'connections', icon: PlugIcon },
] as const

/** The row the rest of the skills stand behind. */
const MORE = 'more-skills'

/** The step under way or just done for a row that couldn't be used. */
type Told = { token: string; text: string; busy?: boolean }

/**
 * The menu for a chat box: `field` is its text, `form` the box it stands over; `cwd` the
 * folder (null: none), `agent` the agent the message goes to (empty: the folder's), `account`
 * its account (empty: the one its new chats start on). `menu` is what the box mounts; `start`
 * puts a `$` in where you were typing (`place`).
 */
export function useResourceMenu({
  field,
  form,
  cwd,
  agent,
  account = '',
  commands = NONE,
  place,
}: {
  field: RefObject<HTMLDivElement | null>
  form: RefObject<HTMLFormElement | null>
  cwd: string | null
  agent: string
  account?: string
  /** The agent's commands: some list a skill only there. */
  commands?: readonly ChatCommand[]
  place: () => Range
}) {
  const [typing, setTyping] = useState<{
    query: string
    taken: ReadonlySet<string>
    lately: readonly string[]
  } | null>(null)
  const [lit, setLit] = useState<string | null>(null)
  const [shut, setShut] = useState<string | null>(null)
  const [told, setTold] = useState<Told | null>(null)
  const [unfolded, setUnfolded] = useState(false)
  // The box was left with the menu up (a sign-in's page opened): it is there again on coming back.
  const left = useRef(false)
  const skills = useResources('skills', cwd ?? '', agent, account)
  const servers = useResources('servers', cwd ?? '', agent, account)
  // Those the agent names only among its commands go by the same words.
  const listed = skills?.items ?? []
  const also = commands.flatMap(({ name, description, skill, own }) =>
    skill && !listed.some((one) => one.token === tokenFor('$', name))
      ? [
          {
            id: name,
            name,
            token: tokenFor('$', name),
            description,
            scope: own ? 'Personal' : '',
          },
        ]
      : [],
  )
  // The skills that come with the app are listed with no folder too; servers are a project's.
  const rows = typing
    ? pickRows(
        [...listed, ...also],
        cwd ? (servers?.items ?? []) : [],
        typing.query,
        typing.taken,
        typing.lately,
      )
    : []
  const query = typing?.query ?? ''
  // "Use $pdf.": the sentence ended, whatever a description ends its own with.
  const ended =
    rows.every((row) => row.group === BY_WHAT) &&
    /[.:]$/.test(query) &&
    spellings(`$${query}`).some((token) => [...listed, ...also].some((one) => one.token === token))
  const open = typing !== null && shut !== typing.query && !ended
  const rest = restText(query, cwd, skills, servers, rows.length)
  // Nothing there at all, and nothing still coming.
  const bare = rows.length === 0 && !query && !rest
  const byId = new Map(rows.map((row) => [row.token, row]))
  const fold = query || unfolded ? null : foldOf(rows, rest)
  const drawn = rows.map((row) => toMenu(row, told?.token === row.token ? told : null))
  const list: MenuRow[] = bare
    ? ADD.map(({ id, name, icon: Icon }) => ({
        id,
        name,
        description: '',
        mark: <Icon />,
      }))
    : fold
      ? drawn.toSpliced(fold.at, fold.count, {
          id: MORE,
          name: `${fold.count} more`,
          group: GROUPS.skill,
          description: '',
          mark: <MoreIcon />,
          quiet: true,
        })
      : drawn
  const litAt = list.findIndex((row) => row.id === lit)
  // The best match, unless it can't be used and another can.
  const usable = list.findIndex((row) => !row.off)
  const active = litAt >= 0 ? litAt : Math.max(0, usable)

  const settings = (page: 'skills' | 'connections', add = false) => {
    if (agent) keepAgent(agent)
    setTyping(null)
    askSettings(page, add)
  }
  const kind: MenuKind = {
    marker: '',
    label: 'Skills and MCP servers',
    none: 'No skills or MCP servers yet',
    width: WIDTH,
    ...(bare
      ? { rest: 'A skill or an MCP server you add can be handed to the agent here.' }
      : rest
        ? { rest }
        : {}),
    does: (row) => {
      const one = byId.get(row.id ?? '')
      if (row.id === MORE) return 'Shows all your skills'
      if (!one) return 'Opens Settings'
      if (!one.off) return 'Puts it in the box'
      return one.fix ? DOES[one.fix] : 'Opens it in Settings'
    },
    whose: (row) => {
      const one = byId.get(row.id ?? '')
      return one ? (one.of ?? one.scope) : ''
    },
    ...(bare
      ? {}
      : {
          foot: (
            <button
              type="button"
              className="yl-pick__add"
              tabIndex={-1}
              onClick={() => settings('connections', true)}
            >
              <PlusIcon size={12} />
              Add
            </button>
          ),
        }),
  }

  // Told once for each change of them. Another box may describe the same name otherwise (another
  // project, or a list it read a moment earlier): two that answered each other would never end.
  const named = useRef('')
  useEffect(() => {
    if (also.length === 0) return
    const now = JSON.stringify([cwd, agent, account, also])
    if (named.current === now) return
    named.current = now
    learn({ cwd: cwd ?? '', agent, account, kind: 'skills', items: also }, true)
  }, [also, cwd, agent, account])

  const ask = (again = false) => {
    askResources('skills', cwd ?? '', agent, account, again)
    if (cwd) askResources('servers', cwd, agent, account, again)
  }

  /** Reads what's being typed at the caret: a trigger opens (or narrows) the menu. */
  const read = () => {
    const box = field.current
    const range = box && selectionIn(box)
    const found = range?.collapsed ? triggerAt(range.startContainer, range.startOffset) : null
    left.current = false
    if (!found || !box) {
      setTyping(null)
      setShut(null)
      return
    }
    if (typing?.query !== found.query) {
      // What's in the message already, but for what's being typed.
      const words = box.textContent ?? ''
      const before = document.createRange()
      before.selectNodeContents(box)
      before.setEnd(found.node, found.start)
      const at = before.toString().length
      const taken = new Set(tokensIn(words).flatMap((one) => (one.at === at ? [] : [one.token])))
      setTyping({ query: found.query, taken, lately: typing?.lately ?? usedLately() })
      setLit(null)
      if (!typing) {
        setTold(null)
        setUnfolded(false)
      }
    }
    ask()
  }

  /** The one step that helps with a row that can't be used now. */
  const help = async (row: Row) => {
    if (!row.fix || !cwd || !agent) return settings(row.kind === 'skill' ? 'skills' : 'connections')
    if (told?.busy) return
    const { token, fix, id } = row
    setTold({ token, busy: true, text: fix === 'signIn' ? 'Opening its page…' : 'One moment…' })
    const done = await serverDo(agent, cwd, id, fix, account)
    setTold({
      token,
      text: !done.ok
        ? (done.error ?? 'That didn’t work')
        : done.url
          ? 'Sign in on the page that opened'
          : '',
    })
    if (done.url) openPage(done.url)
    ask(true)
  }

  /** Puts a pick in the message in place of what's typed, a space after it. */
  const pick = (id: string | undefined) => {
    const add = ADD.find((one) => one.id === id)
    if (bare && add) return settings(add.page, add.page === 'connections')
    if (id === MORE && fold) {
      setUnfolded(true)
      // On to the first of those it stood for.
      return setLit(rows[fold.at]!.token)
    }
    const row = byId.get(id ?? '')
    const box = field.current
    if (!box || !row) return
    if (row.off) return void help(row)
    const range = selectionIn(box)
    const found = range ? triggerAt(range.startContainer, range.startOffset) : null
    if (!found) return
    const span = document.createRange()
    span.setStart(found.node, found.start)
    // The space that is there already is the one after it.
    span.setEnd(found.node, found.end + (found.node.data[found.end] === ' ' ? 1 : 0))
    box.focus({ preventScroll: true })
    insertPick(box, span, row.token)
    setTyping(null)
  }

  // The box's own events: what's typed, the keys while the menu is up, leaving the box.
  useEffect(() => {
    const box = field.current
    if (!box) return
    const onKey = (e: KeyboardEvent) => {
      if (!open || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      let handled = true
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const by = e.key === 'ArrowDown' ? 1 : -1
        if (list.length > 0) setLit(list[(active + by + list.length) % list.length]!.id!)
      } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        // Nothing to put in: Enter goes on to send, as it would.
        if (list.length === 0) handled = false
        else pick(list[active]!.id)
      } else if (e.key === 'Escape') setShut(query)
      else handled = false
      if (!handled) return
      // The box's own keys (send, the slash menu) don't see it.
      e.preventDefault()
      e.stopPropagation()
    }
    const onSelection = () => {
      if (typing) read()
    }
    const onBlur = () => {
      left.current = open
      setTyping(null)
    }
    const onFocus = () => {
      if (left.current) read()
    }
    box.addEventListener('input', read)
    box.addEventListener('keydown', onKey)
    box.addEventListener('blur', onBlur)
    box.addEventListener('focus', onFocus)
    document.addEventListener('selectionchange', onSelection)
    return () => {
      box.removeEventListener('input', read)
      box.removeEventListener('keydown', onKey)
      box.removeEventListener('blur', onBlur)
      box.removeEventListener('focus', onFocus)
      document.removeEventListener('selectionchange', onSelection)
    }
  })

  /** The + menu's row: a `$` where you were typing, a space before it after a word. */
  const start = () => {
    const box = field.current
    if (!box) return
    box.focus({ preventScroll: true })
    const at = place()
    caretAt(at)
    document.execCommand('insertText', false, /\S$/.test(textAround(at).before) ? ' $' : '$')
  }

  const menu = (
    <SlashMenu
      open={open}
      anchor={form}
      commands={list}
      active={active}
      onActive={(at) => setLit(list[at]?.id ?? null)}
      onPick={(row) => pick(row.id)}
      kind={kind}
    />
  )
  return { menu, start }
}

/** A row as the sheet draws it. */
function toMenu(row: Row, told: Told | null): MenuRow {
  const mark = markFor(row)
  // "Sign in on the page that opened" is over once that sign-in has failed.
  const over = !told?.busy && row.off === SIGN_IN_FAILED
  const about = row.off ? (!over && told?.text) || row.off : row.description
  return {
    id: row.token,
    name: row.name,
    group: row.group,
    // What keeps it from being used stands on the card in full, before what it does.
    description: row.off ? [about, row.description].filter(Boolean).join('. ') : row.description,
    about,
    mark: mark ? <ProviderLogo src={mark} /> : <ToolIcon />,
    ...(row.off ? { off: true } : {}),
    end: row.off ? (
      <span className="yl-pick__step">
        {told?.busy && <RunningIcon kind="chase" />}
        {row.fix ? STEPS[row.fix] : 'Details'}
      </span>
    ) : row.where ? (
      <span className="yl-pick__row-end">{row.where}</span>
    ) : undefined,
  }
}
