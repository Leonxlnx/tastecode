import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ChatCommand } from '@yolren/contracts'
import { OWN } from './chat/commands'
import { light } from './menu'
import { atRest, glideHeight, heightOf } from './glide'
import { reducedMotion } from './pages/motion'
import { PRODUCT_NAME } from './product'

const SHOWN = 60
const WIDTH = 340
const SIDE = 248
/** Narrower than this its words would stand one under the other: the card is left out then. */
const SIDE_LEAST = 150
const GAP = 8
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
    else if (aliases.some((alias) => alias.startsWith(query))) starts.push(command)
    else if (name.split(/[-:_]/).some((word) => word.startsWith(query))) words.push(command)
    else if (name.includes(query)) inside.push(command)
    // Not a saved prompt by a word of its text: Enter would put it in for a path like "/api".
    else if (
      query.length > 1 &&
      command.text === undefined &&
      command.description.toLowerCase().includes(query)
    )
      about.push(command)
  }
  return [...exact, ...exactAlias, ...starts, ...words, ...inside, ...about].slice(0, SHOWN)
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

/** What the sheet lists, when it isn't the slash commands: the skills under `$` and the MCP
    servers under `@` (ResourceMenu.tsx), each row named with its marker. */
export type MenuKind = {
  marker: string
  label: string
  /** What it says with nothing to show. */
  none: string
  /** The card's foot: what Enter does with one, and whose it is. */
  does: (command: ChatCommand) => string
  whose: (command: ChatCommand, agent?: string) => string
  /** One that can't be picked now (shown quieter). */
  off?: (command: ChatCommand) => boolean
}

const SLASH: MenuKind = {
  marker: '/',
  label: 'Commands',
  none: 'No command by that name',
  does: (command) =>
    command.hint || command.text !== undefined ? 'Puts it in the box' : 'Runs it',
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
  agent,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  commands: ChatCommand[]
  active: number
  onActive: (at: number) => void
  onPick: (command: ChatCommand) => void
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
    el.style.left = `${Math.round(box.left)}px`
    el.style.bottom = `${Math.round(innerHeight - box.top + GAP)}px`
    el.style.width = `${Math.round(Math.min(WIDTH, box.width))}px`
    el.style.maxHeight = `${Math.round(Math.max(160, box.top - GAP - 16))}px`
  })
  useLayoutEffect(() => {
    if (!open) return
    const row = sheet.current?.querySelector<HTMLElement>(`[data-at="${active}"]`)
    light(highlight.current, row)
    row?.scrollIntoView({ block: 'nearest' })
  })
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
    const box = atRest(sheet.current)
    // Over the chat's own column and never past it, as the model's card (ModelPicker): in a small
    // window as wide as what is left beside the sheet.
    const column = anchor.current?.closest('.nd-main')?.getBoundingClientRect()
    const room = (column?.right ?? innerWidth) - GAP - (box.right + GAP)
    const right = room >= SIDE_LEAST
    el.toggleAttribute('data-no-room', !right && box.left - GAP - SIDE < (column?.left ?? 0) + GAP)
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

  const names = shown.commands.map((command) => command.name).join(' ')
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
        aria-label={kind.label}
        data-closing={!open || undefined}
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
                  // A saved prompt may be called as a command is.
                  key={command.text === undefined ? command.name : `saved ${command.name}`}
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
              <div key={lit.name} className="yl-slash__words">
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
