import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { ChatCommand } from '@yolren/contracts'
import { OWN } from './chat/commands'
import { BY_WHAT, inWords } from './features/composer/match'
import { light } from './menu'
import { atRest, glideHeight, heightOf } from './glide'
import { reducedMotion } from './pages/motion'
import { PRODUCT_NAME } from './product'
import './styles/features/menus.css'

const SHOWN = 60
const WIDTH = 340
const SIDE = 248
/** Narrower than this its words would stand one under the other: the card is left out then. */
const SIDE_LEAST = 150
const GAP = 8
/** The least a sheet is given to stand in. */
const LEAST = 160
const LEAVE_MS = 130
const RESIZE = { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
const ALONG = { duration: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

type SlashCommand = ChatCommand & { aliases?: readonly string[] }

export function matching<T extends SlashCommand>(
  commands: T[],
  typed: string,
  options?: { mid?: boolean },
): T[] {
  const query = typed.toLowerCase()
  if (!query) return commands.slice(0, SHOWN)
  const exact: T[] = []
  const exactAlias: T[] = []
  const starts: T[] = []
  const aliasStarts: T[] = []
  const words: T[] = []
  const inside: T[] = []
  const about: T[] = []
  for (const command of commands) {
    const name = command.name.toLowerCase()
    const aliases = command.aliases?.map((one) => one.toLowerCase()) ?? []
    if (name === query) exact.push(command)
    else if (aliases.includes(query)) exactAlias.push(command)
    else if (name.startsWith(query)) starts.push(command)
    else if (options?.mid) continue
    // After every name that does: "/re" is /rename, and /reset only then.
    else if (aliases.some((alias) => alias.startsWith(query))) aliasStarts.push(command)
    else if (name.split(/[-:_]/).some((word) => word.startsWith(query))) words.push(command)
    else if (name.includes(query)) inside.push(command)
    // Not a saved prompt by a word of its text: Enter would put it in for a path like "/api".
    else if (query.length > 1 && command.text === undefined && inWords(command.description, query))
      about.push(command)
  }
  return [...exact, ...exactAlias, ...starts, ...aliasStarts, ...words, ...inside, ...about].slice(
    0,
    SHOWN,
  )
}

/** Whose a command is. The app's own are known by what they say, not as the objects they are:
    /model and /effort are copies with a hint of their own (commands.ts). `agent`: the name of
    the agent in use, whose built-in ones the rest are. */
const whose = (command: ChatCommand, agent = '') =>
  command.text !== undefined
    ? 'Saved prompt'
    : OWN.some((own) => own.name === command.name && own.description === command.description)
      ? PRODUCT_NAME
      : command.own
        ? 'Yours'
        : agent

/** Letters of a choice that surely stand on one line of the card. */
const CHOICE_LINE = 24

/** What a command takes, to be broken between its choices and not inside one ("Opus 5.5"). A
    sentence, as other agents and your own commands have it, breaks between its words. */
const unbroken = (hint: string) => {
  const choices = hint.replace(/\|(?=\S)/g, '|\u200b').split(' | ')
  if (choices.length < 2) return choices[0]
  return choices
    .map((one) => (one.length > CHOICE_LINE ? one : one.replaceAll(' ', '\u00a0')))
    .join('\u00a0| ')
}

/** A row of the sheet. A command is one as it is; what else there is to say of it is what the
    skills and MCP servers under `$` need (ResourceMenu.tsx). */
export type MenuRow = ChatCommand & {
  /** What tells it from every other row; absent: its name does. */
  id?: string
  /** The heading it stands under: rows of one stand together. */
  group?: string
  /** Before its name. */
  mark?: ReactNode
  /** One line of what it does, after its name. */
  about?: string
  /** At its end. */
  end?: ReactNode
  /** It can't be used now (shown quieter). */
  off?: boolean
  /** It is no thing to pick but leads to some. */
  quiet?: boolean
}

/** What the sheet lists, when it isn't the slash commands. */
export type MenuKind = {
  /** Before every name; '' where the marks say what they are. */
  marker: string
  label: string
  /** What it says with nothing to show. */
  none: string
  /** Under the rows: what is still missing from them. */
  rest?: string
  width?: number
  /** Its groups want more rows than the commands. */
  tall?: boolean
  /** The card's foot: what Enter does with one, and whose it is. */
  does: (row: MenuRow) => string
  whose: (row: MenuRow, agent?: string) => string
  /** At the end of the keys' line. */
  foot?: ReactNode
}

const SLASH: MenuKind = {
  marker: '/',
  label: 'Commands',
  none: 'No command by that name',
  does: (command) =>
    command.hint || command.text !== undefined ? 'Puts it in the box' : 'Runs it',
  whose,
}

/** The heading a command stands under: whose it is, as its card says it. */
const groupOf = (command: ChatCommand, agent?: string) => {
  const said = whose(command, agent)
  return command.text !== undefined ? 'Saved prompts' : said || 'Commands'
}

/** What stays as a sheet narrows: rows of one group together, the group with the best match
    first. */
function inGroups(rows: readonly MenuRow[], agent?: string): MenuRow[] {
  const named = rows.map((row) =>
    row.group === undefined ? { ...row, group: groupOf(row, agent) } : row,
  )
  const groups = [...new Set(named.map((row) => row.group))]
  return groups.flatMap((group) => named.filter((row) => row.group === group))
}

/** The commands as the sheet lists them, for whoever moves through them by their place. */
export const listed = (
  commands: readonly ChatCommand[],
  typed: string,
  agent?: string,
  options?: { mid?: boolean },
): MenuRow[] => {
  const query = typed.toLowerCase()
  return inGroups(
    matching<SlashCommand & MenuRow>([...commands], typed, options).map((command) =>
      // Found only by what it does: after every one whose name fits.
      [command.name, ...(command.aliases ?? [])].some((name) => name.toLowerCase().includes(query))
        ? command
        : { ...command, group: BY_WHAT },
    ),
    agent,
  )
}

const idOf = (row: MenuRow) =>
  // A saved prompt may be called as a command is.
  row.id ?? (row.text === undefined ? row.name : `saved ${row.name}`)

/** The rows by their headings, each run with where it starts. */
function groupsOf(rows: readonly MenuRow[]) {
  const runs: { group: string | undefined; from: number; rows: MenuRow[] }[] = []
  for (const [at, row] of rows.entries()) {
    const last = runs.at(-1)
    if (last && last.group === row.group) last.rows.push(row)
    else runs.push({ group: row.group, from: at, rows: [row] })
  }
  return runs
}

/** Whether the pointer moved itself: a list also moves under one that lies still, as the keys scroll
    it or typing makes it shorter, and the browser says that the same way. Only a pointer that
    moved may light a row, or it would take the light from the keys. */
export function useMoved(open: boolean) {
  const last = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  useEffect(() => {
    if (!open) return
    const note = ({ screenX: x, screenY: y }: PointerEvent) => {
      const was = last.current
      last.current = { x, y, moved: was !== null && (was.x !== x || was.y !== y) }
    }
    document.addEventListener('pointermove', note, true)
    return () => {
      document.removeEventListener('pointermove', note, true)
      last.current = null
    }
  }, [open])
  return () => last.current?.moved ?? false
}

/** Puts a sheet over its box, or under it where the box stands too near the top for that and
    there is more room below. `ceiling`: where the chat's own card begins, so a tall sheet never
    lies over the tabs. */
export function hangOver(sheet: HTMLElement, box: DOMRect, width: number, ceiling = 0) {
  const over = box.top - GAP - Math.max(16, ceiling + GAP)
  const under = innerHeight - box.bottom - GAP - 16
  const below = over < LEAST + 60 && under > over
  sheet.style.left = `${Math.round(box.left)}px`
  sheet.style.width = `${Math.round(Math.min(width, box.width))}px`
  sheet.style.bottom = below ? 'auto' : `${Math.round(innerHeight - box.top + GAP)}px`
  sheet.style.top = below ? `${Math.round(box.bottom + GAP)}px` : 'auto'
  sheet.style.maxHeight = `${Math.round(Math.max(LEAST, below ? under : over))}px`
  sheet.dataset['side'] = below ? 'below' : 'above'
}

export function SlashMenu({
  open,
  anchor,
  commands,
  active,
  onActive,
  onPick,
  kind = SLASH,
  agent,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  commands: readonly MenuRow[]
  active: number
  onActive: (at: number) => void
  onPick: (command: MenuRow) => void
  kind?: MenuKind
  /** The name of the agent whose commands these are. */
  agent?: string
}) {
  const sheet = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const listHeight = useRef(0)
  const sideAt = useRef<{ top: number; about: number; name?: string } | null>(null)
  const sideGlide = useRef<Animation | null>(null)
  const host = anchor.current?.closest<HTMLElement>('.nd') ?? null
  const id = useId()

  const [shown, setShown] = useState({ commands, active })
  if (open && (shown.commands !== commands || shown.active !== active))
    setShown({ commands, active })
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
    const column = anchor.current?.closest('.nd-main')?.getBoundingClientRect()
    hangOver(el, box, kind.width ?? WIDTH, column?.top)
  })
  useLayoutEffect(() => {
    if (!open) return
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${active}"]`)
    light(highlight.current, row)
    // The first one brings its heading along.
    if (active === 0 && scroll.current) scroll.current.scrollTop = 0
    else row?.scrollIntoView({ block: 'nearest' })
  })
  // The keys stay in the box, so it is the box that tells a screen reader which row is lit.
  useLayoutEffect(() => {
    const box = anchor.current?.querySelector('[role="textbox"]')
    if (!open || !box) return
    box.setAttribute('aria-controls', id)
    if (commands.length > 0) box.setAttribute('aria-activedescendant', `${id}-${active}`)
    return () => {
      box.removeAttribute('aria-controls')
      box.removeAttribute('aria-activedescendant')
    }
  }, [open, anchor, id, active, commands.length])
  const moved = useMoved(open)
  const litRow = shown.commands[shown.active]
  const litName = litRow && idOf(litRow)
  useLayoutEffect(() => {
    const el = side.current
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${shown.active}"]`)
    const about = el?.querySelector<HTMLElement>('.yl-slash__about')
    if (!el || !row || !about || !sheet.current || !open) {
      sideAt.current = null
      return
    }
    const was = sideAt.current
    const box = atRest(sheet.current)
    // Over the chat's own column and never past it, as the model's card (ModelPicker): in a small
    // window as wide as what is left beside the sheet.
    const column = anchor.current?.closest('.nd-main')?.getBoundingClientRect()
    const room = (column?.right ?? innerWidth) - GAP - (box.right + GAP)
    const right = room >= SIDE_LEAST
    const out = !right && box.left - GAP - SIDE < (column?.left ?? 0) + GAP
    el.toggleAttribute('data-no-room', out)
    // Without the card beside it, a row says itself what it does.
    sheet.current.toggleAttribute('data-alone', out)
    el.dataset['side'] = right ? 'right' : 'left'
    el.style.width = `${Math.floor(right ? Math.min(SIDE, room) : SIDE)}px`
    el.style.left = `${Math.round(right ? box.right + GAP : box.left - GAP - SIDE)}px`
    const aboutRest =
      was && was.name === litName ? was.about : glideHeight(about, was?.about ?? 0, ALONG)
    // The card's height as it will rest, whatever its white card is drawn at just now.
    const height = el.getBoundingClientRect().height - heightOf(about) + aboutRest
    // Level with its row, but never hanging below the sheet (with a row or two left, the
    // card is the taller one and stood over the chat box's edge).
    const level = Math.min(atRest(sheet.current, row).top - 4, box.bottom - height)
    const top = Math.round(Math.min(Math.max(level, 8), innerHeight - height - 8))
    sideAt.current = { top, about: aboutRest, name: litName }
    if (was?.top === top) return
    const drawn = el.getBoundingClientRect().top
    sideGlide.current?.cancel()
    el.style.top = `${top}px`
    if (was && !reducedMotion())
      sideGlide.current = el.animate(
        [{ translate: `0 ${drawn - top}px` }, { translate: '0 0' }],
        ALONG,
      )
  })

  const names = shown.commands.map(idOf).join(' ')
  useLayoutEffect(() => {
    const box = scroll.current
    if (!box) {
      listHeight.current = 0
      return
    }
    listHeight.current = glideHeight(box, listHeight.current, RESIZE)
  }, [names, gone])

  if (!host || gone) return null
  const lit = shown.commands[shown.active]
  return createPortal(
    <>
      <div
        ref={sheet}
        className="yl-dd yl-slash nd-menu"
        role="listbox"
        id={id}
        aria-label={kind.label}
        data-tall={kind.tall || undefined}
        data-closing={!open || undefined}
        onMouseDown={(e) => e.preventDefault()}
      >
        <div className="yl-dd__card yl-slash__card">
          <div ref={scroll} className="yl-slash__list">
            <span ref={highlight} className="yl-dd__hl" aria-hidden />
            {shown.commands.length === 0 && !kind.rest && (
              <p className="yl-slash__none">{kind.none}</p>
            )}
            {groupsOf(shown.commands).map(({ group, from, rows }) => (
              <div key={group ?? ''} role={group ? 'group' : 'presentation'} aria-label={group}>
                {group && (
                  <p className="yl-slash__group" aria-hidden>
                    {group}
                  </p>
                )}
                {rows.map((row, nth) => {
                  const at = from + nth
                  const about = row.about ?? row.description
                  return (
                    <div
                      key={idOf(row)}
                      id={`${id}-${at}`}
                      data-at={at}
                      className={`yl-dd__item yl-slash__item${row.off ? ' f-composer-off' : ''}`}
                      data-quiet={row.quiet || undefined}
                      role="option"
                      aria-selected={at === shown.active}
                      onPointerMove={() => {
                        if (open && at !== active && moved()) onActive(at)
                      }}
                      onClick={() => open && onPick(row)}
                    >
                      {row.mark && <span className="yl-dd__icon">{row.mark}</span>}
                      <span className="yl-slash__name">
                        {kind.marker}
                        {row.name}
                      </span>
                      {row.hint && <span className="yl-slash__hint">{row.hint}</span>}
                      {about && (
                        <span
                          className="yl-slash__hint yl-slash__line"
                          data-always={row.about !== undefined || undefined}
                        >
                          {about}
                        </span>
                      )}
                      {row.end}
                    </div>
                  )
                })}
              </div>
            ))}
            {kind.rest && <p className="yl-slash__none">{kind.rest}</p>}
          </div>
        </div>
        <div className="yl-slash__keys" aria-hidden={!kind.foot || undefined}>
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">↑</kbd>
            <kbd className="yl-dd__key">↓</kbd> Move
          </span>
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">↵</kbd> Use
          </span>
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">tab</kbd> Complete
          </span>
          <span className="yl-slash__key">
            <kbd className="yl-dd__key">esc</kbd> Close
          </span>
          {kind.foot}
        </div>
      </div>
      <div
        ref={side}
        className="yl-slash__side"
        aria-hidden
        data-closing={!open || undefined}
        // A row that says all there is to it needs no card that says it again.
        data-empty={!lit || (lit.mark !== undefined && !lit.description) || undefined}
      >
        {lit && (
          <div className="yl-slash__side-in">
            <div className="yl-slash__about">
              <div key={idOf(lit)} className="yl-slash__words">
                <p className="yl-slash__about-name">
                  {kind.marker}
                  {lit.name}
                  {lit.hint && <span className="yl-slash__about-hint">{unbroken(lit.hint)}</span>}
                </p>
                {lit.description && <p className="yl-slash__desc">{lit.description}</p>}
              </div>
            </div>
            <div className="yl-slash__about-foot">
              <kbd className="yl-dd__key">↵</kbd>
              {/* Keyed by their words, not the command: they fade in only when they change
                  (the user: "Runs it" staying put needs no animation). */}
              <span key={`does:${kind.does(lit)}`} className="yl-slash__about-does yl-slash__words">
                {kind.does(lit)}
              </span>
              <span
                key={`whose:${kind.whose(lit, agent)}`}
                className="yl-slash__about-whose yl-slash__words"
              >
                {kind.whose(lit, agent)}
              </span>
            </div>
          </div>
        )}
      </div>
    </>,
    host,
  )
}
