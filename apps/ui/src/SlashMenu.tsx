/**
 * The chat box's slash commands: typing / at the start of the box lists the commands, the
 * list narrowing as you type the name (word start first, then anywhere). The keys stay in
 * the box: ↑ ↓ move, Enter or Tab puts the command in (its arguments after it, if it takes
 * any), Escape closes. It's the menus' sheet, standing over the box: the names in its rows,
 * and the lit one's card beside it, level with the row (the user's ask, after Claude Code's
 * own picker). That card is built as the model picker's info card is (a plain white bubble
 * with only the description didn't fit: "we never used that style"): a white card, the
 * command and what it takes, then what it does, a long one cut at six lines, resting on the
 * grey tray, which says what Enter does with it and whose it is. Moving between commands it
 * goes along quickly and quietly: it glides to the new row as its card takes the new one's
 * height, and the words fade in, all in 160ms. Its words used to roll letter by letter and
 * what it does rose in from the side, slowly, which the user found annoying ("remove the
 * animation, or do something simple"); then with nothing moving it was too still ("still
 * have some kind of animation, just not intense"). A long name (a skill's) wraps.
 *
 * The commands are Claude Code's own, as it lists them for the folder (its built-in ones,
 * the folder's and yours, and skills: chat/store.ts, useCommands), sent as the message
 * text, which is how Claude Code runs them. A few are Yolren's (`OWN` in chat/commands.ts),
 * done here instead of being sent.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ChatCommand } from '@yolren/contracts'
import { OWN } from './chat/commands'
import { light } from './menu'
import { glideHeight } from './glide'
import { reducedMotion } from './pages/motion'
import { PRODUCT_NAME } from './product'

/** The most it shows; the rest come as you type. */
const SHOWN = 60
const WIDTH = 340
/** The card beside the sheet that says what the lit command does. */
const SIDE = 248
const GAP = 8
/** How long it takes to go once closed (desktop.css's `yl-slash-out`). */
const LEAVE_MS = 130
const RESIZE = { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
/** The card going to another command: short and soft. */
const ALONG = { duration: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

/** The commands that match what's typed after the slash, the best matches first. */
export function matching(commands: ChatCommand[], typed: string): ChatCommand[] {
  const query = typed.toLowerCase()
  if (!query) return commands.slice(0, SHOWN)
  const starts: ChatCommand[] = []
  const words: ChatCommand[] = []
  const inside: ChatCommand[] = []
  const about: ChatCommand[] = []
  for (const command of commands) {
    const name = command.name.toLowerCase()
    if (name.startsWith(query)) starts.push(command)
    else if (name.split(/[-:_]/).some((word) => word.startsWith(query))) words.push(command)
    else if (name.includes(query)) inside.push(command)
    // Last, what it does: /new finds /clear, "Start a new chat".
    else if (query.length > 1 && command.description.toLowerCase().includes(query))
      about.push(command)
  }
  return [...starts, ...words, ...inside, ...about].slice(0, SHOWN)
}

/** Whose a command is: Yolren's own, the folder's or yours, or Claude Code's. */
const whose = (command: ChatCommand) =>
  OWN.some((own) => own === command) ? PRODUCT_NAME : command.own ? 'Yours' : 'Claude Code'

/** What the sheet lists, when it isn't the slash commands: the skills under `$` and the MCP
    servers under `@` (ResourceMenu.tsx), each row named with its marker. */
export type MenuKind = {
  marker: string
  label: string
  /** What it says with nothing to show. */
  none: string
  /** The card's foot: what Enter does with one, and whose it is. */
  does: (command: ChatCommand) => string
  whose: (command: ChatCommand) => string
  /** One that can't be picked now (shown quieter). */
  off?: (command: ChatCommand) => boolean
}

const SLASH: MenuKind = {
  marker: '/',
  label: 'Commands',
  none: 'No command by that name',
  does: (command) => (command.hint ? 'Puts it in the box' : 'Runs it'),
  whose,
}

export function SlashMenu({
  open,
  anchor,
  commands,
  active,
  onActive,
  onPick,
  kind = SLASH,
}: {
  /** Whether it's up. Closed, it fades away with what it last showed before it goes. */
  open: boolean
  /** The chat box: the sheet stands over it, as wide as it allows. */
  anchor: RefObject<HTMLElement | null>
  /** What matches, in order. */
  commands: ChatCommand[]
  active: number
  onActive: (at: number) => void
  onPick: (command: ChatCommand) => void
  kind?: MenuKind
}) {
  const sheet = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const highlight = useRef<HTMLSpanElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const listHeight = useRef(0)
  /** The card's place and its white card's height as they rest, and whose they are. */
  const sideAt = useRef<{ top: number; about: number; name?: string } | null>(null)
  const sideGlide = useRef<Animation | null>(null)
  const host = anchor.current?.closest<HTMLElement>('.nd') ?? null

  // What it shows: the props while it's up, what it last showed as it leaves.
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

  // Stands over the box, held by its bottom edge, its left edge on the box's. Only while
  // open: the box renders on every keystroke, and measuring it then laid the page out.
  useLayoutEffect(() => {
    if (!open) return
    const box = anchor.current?.getBoundingClientRect()
    const el = sheet.current
    if (!box || !el) return
    el.style.left = `${Math.round(box.left)}px`
    el.style.bottom = `${Math.round(innerHeight - box.top + GAP)}px`
    el.style.width = `${Math.round(Math.min(WIDTH, box.width))}px`
    el.style.maxHeight = `${Math.round(Math.max(160, box.top - GAP - 16))}px`
  })
  // The row you're on lit, and kept in sight.
  useLayoutEffect(() => {
    if (!open) return
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${active}"]`)
    light(highlight.current, row)
    row?.scrollIntoView({ block: 'nearest' })
  })
  // What the lit command does, beside the sheet (right if there's room, else left), level
  // with its row. Going to another command, its white card's height glides to the new one's
  // and the card glides to the new row, each from where it's drawn.
  const litName = shown.commands[shown.active]?.name
  useLayoutEffect(() => {
    const el = side.current
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${shown.active}"]`)
    const about = el?.querySelector<HTMLElement>('.yl-slash__about')
    if (!el || !row || !about || !sheet.current || !open) {
      sideAt.current = null
      return
    }
    const was = sideAt.current
    const box = sheet.current.getBoundingClientRect()
    const right = box.right + GAP + SIDE <= innerWidth - 8
    el.dataset['side'] = right ? 'right' : 'left'
    el.style.left = `${Math.round(right ? box.right + GAP : box.left - GAP - SIDE)}px`
    const aboutRest =
      was && was.name === litName ? was.about : glideHeight(about, was?.about ?? 0, ALONG)
    // The card's height as it will rest, whatever its white card is drawn at just now.
    const height = el.offsetHeight - about.getBoundingClientRect().height + aboutRest
    // Level with its row, but never hanging below the sheet (with a row or two left, the
    // card is the taller one and stood over the chat box's edge).
    const level = Math.min(row.getBoundingClientRect().top - 4, box.bottom - height)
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

  // The list narrowing as you type: its height glides from what it was, the sheet's top
  // with it (it's held by its bottom).
  const names = shown.commands.map((command) => command.name).join(' ')
  useLayoutEffect(() => {
    const box = scroll.current
    // Gone, it forgets its height: opened again it's simply there, not gliding from what
    // it last was.
    if (!box) {
      listHeight.current = 0
      return
    }
    // From where it's drawn now (mid-glide, that's between two heights) to where it rests.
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
        aria-label={kind.label}
        data-closing={!open || undefined}
        // The box keeps focus; a press here mustn't take it.
        onMouseDown={(e) => e.preventDefault()}
      >
        <div className="yl-dd__card yl-slash__card">
          <div ref={scroll} className="yl-slash__list">
            <span ref={highlight} className="yl-dd__hl" aria-hidden />
            {shown.commands.length === 0 ? (
              <p className="yl-slash__none">{kind.none}</p>
            ) : (
              shown.commands.map((command, at) => (
                <div
                  key={command.name}
                  data-at={at}
                  className={`yl-dd__item yl-slash__item${kind.off?.(command) ? ' f-composer-off' : ''}`}
                  role="option"
                  aria-selected={at === shown.active}
                  onPointerMove={() => {
                    if (open && at !== active) onActive(at)
                  }}
                  onClick={() => open && onPick(command)}
                >
                  <span className="yl-slash__name">
                    {kind.marker}
                    {command.name}
                  </span>
                  {command.hint && <span className="yl-slash__hint">{command.hint}</span>}
                </div>
              ))
            )}
          </div>
        </div>
        <div className="yl-slash__keys" aria-hidden>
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
        </div>
      </div>
      <div
        ref={side}
        className="yl-slash__side"
        aria-hidden
        data-closing={!open || undefined}
        data-empty={!lit || undefined}
      >
        {lit && (
          <div className="yl-slash__side-in">
            <div className="yl-slash__about">
              {/* A fresh one for each command, so its words fade in. */}
              <div key={lit.name} className="yl-slash__words">
                <p className="yl-slash__about-name">
                  {kind.marker}
                  {lit.name}
                  {lit.hint && <span className="yl-slash__about-hint">{lit.hint}</span>}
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
                key={`whose:${kind.whose(lit)}`}
                className="yl-slash__about-whose yl-slash__words"
              >
                {kind.whose(lit)}
              </span>
            </div>
          </div>
        )}
      </div>
    </>,
    host,
  )
}
