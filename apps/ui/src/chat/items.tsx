/**
 * What a chat is made of, drawn (ChatView.tsx puts them in order): your messages, the
 * agent's steps (each tool call a row that opens to what it printed or, for an edit, the
 * change), a question it asks, a notice from Yolren, the turn's end (the files it changed,
 * how long it worked) and the end-of-turn box.
 *
 * A step that needs your say (`asking`) is drawn as a card of its own, opened: what it
 * wants to do (the command, the change) on white, and on the tray under it Deny, "don't ask
 * again" when that can be offered, and Allow. The files card and the end-of-turn box are
 * built the same way (a white card resting on the tray grey), as the menus are.
 *
 * A message of yours has its own controls, beside it under the pointer: Copy, Edit (it
 * turns into a field; sending takes the chat back to there) and Fork from here. A turn's
 * closing line has Copy (what the agent wrote) and Fork from here.
 *
 * What opens in place (a step, a folded run of steps, a changed file) says so to the chat
 * (`Folds`), so one button in its header can close them all.
 *
 * Styles: chat.css.
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from 'react'
import type { ChatFile, ChatHunk, ChatItem, ChatToolKind } from '@yolren/contracts'
import {
  ChangesIcon,
  DuplicateIcon,
  ExternalIcon,
  FailedIcon,
  FileIcon,
  ForkIcon,
  GlobeIcon,
  PencilIcon,
  RunningIcon,
  SearchIcon,
  SideChatIcon,
  TerminalIcon,
  ToolIcon,
  WarningIcon,
} from '../icons'
import { CheckIcon, ChevronIcon, CloseIcon } from '../pages/NavIcons'
import { reducedMotion } from '../pages/motion'
import { baseName, dirName } from '../paths'
import { Tip } from '../Tip'
import { PictureChip } from './Lightbox'
import { refill } from './refill'
import { HelperMeta } from '../features/subagents/parts'
import {
  answerAsk,
  arrivesQuietly,
  COMMIT,
  count,
  dismissWrap,
  openLink,
  PULL_REQUEST,
  took,
  wordsOf,
} from './store'
import {
  afterPick,
  answeredAll,
  answersOf,
  ownChosen,
  trayWords,
  withOwn,
  type Own,
} from '../features/answers/answers'
import { OwnAnswer } from '../features/answers/OwnAnswer'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>
export type Tool = Of<'tool'>

/* ---------- A change ---------- */

type Line = { kind: 'add' | 'del' | 'same' | 'hunk'; n?: number; text: string }

/** A change's lines with their numbers, where those are known (a change still being asked
    about has none yet). */
function linesOf(hunks: ChatHunk[]): Line[] {
  const lines: Line[] = []
  hunks.forEach((hunk, at) => {
    const known = hunk.newStart > 0
    let from = hunk.oldStart
    let to = hunk.newStart
    if (at > 0) lines.push({ kind: 'hunk', text: known ? `Line ${hunk.newStart}` : 'And' })
    for (const line of hunk.lines) {
      const text = line.slice(1)
      if (line.startsWith('+')) lines.push({ kind: 'add', text, ...(known ? { n: to++ } : {}) })
      else if (line.startsWith('-'))
        lines.push({ kind: 'del', text, ...(known && from > 0 ? { n: from++ } : {}) })
      else {
        lines.push({ kind: 'same', text, ...(known ? { n: to } : {}) })
        from++
        to++
      }
    }
  })
  return lines
}

/** How many lines of a change show before "Show all". */
const FIRST_LINES = 60

export function Patch({ hunks }: { hunks: ChatHunk[] }) {
  const [all, setAll] = useState(false)
  const lines = linesOf(hunks)
  const shown = all ? lines : lines.slice(0, FIRST_LINES)
  return (
    <div className="yl-diff yl-th__diff">
      {shown.map((line, i) => (
        <div
          key={i}
          className="yl-diff__line"
          data-kind={line.kind === 'same' ? undefined : line.kind}
        >
          <span className="yl-diff__n">{line.n ?? ''}</span>
          <span className="yl-diff__sign">
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
          </span>
          <span className="yl-diff__text">{line.text || ' '}</span>
        </div>
      ))}
      {lines.length > shown.length && (
        <button className="yl-more yl-hov" onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </button>
      )}
    </div>
  )
}

function Counts({ file }: { file: Pick<ChatFile, 'added' | 'removed'> }) {
  return (
    <span className="yl-th__counts">
      {file.added > 0 && <span className="yl-plus">+{file.added}</span>}
      {file.removed > 0 && <span className="yl-minus">−{file.removed}</span>}
    </span>
  )
}

/**
 * What's open in a chat, by id: a step, a folded run of steps, a changed file. The chat
 * holds it (ChatView.tsx), so its header can offer Collapse all once a few are open (the
 * user's ask: the Files tool's button). Without one (the side chat) each keeps its own.
 */
export const Folds = createContext<{
  opened: ReadonlySet<string>
  set: (id: string, open: boolean) => void
} | null>(null)

function useOpen(id: string): [boolean, (open: boolean) => void] {
  const shared = useContext(Folds)
  const [own, setOwn] = useState(false)
  return shared ? [shared.opened.has(id), (open) => shared.set(id, open)] : [own, setOwn]
}

/** The glides' curve: quick off the mark, a long soft landing. */
const GLIDE = 'cubic-bezier(0.22, 1, 0.36, 1)'

/** Something that opens downwards in place; what's inside is drawn from the first time
    it's opened, and stays, so it can fold away. */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  return (
    <div className="yl-acc" data-open={open || undefined} inert={!open}>
      <div className="yl-acc__inner">{seen && children}</div>
    </div>
  )
}

/* ---------- Steps ---------- */

const ICONS: Record<ChatToolKind, ComponentType<{ size?: number }>> = {
  read: FileIcon,
  edit: PencilIcon,
  run: TerminalIcon,
  search: SearchIcon,
  web: GlobeIcon,
  agent: SideChatIcon,
  other: ToolIcon,
}

/** What's being asked, by the kind of step. */
const ASKS: Record<ChatToolKind, string> = {
  read: 'Allow it to read this?',
  edit: 'Allow this change?',
  run: 'Allow it to run this?',
  search: 'Allow this search?',
  web: 'Allow it to go online for this?',
  agent: 'Allow it to start a helper?',
  other: 'Allow it to use this tool?',
}

/** How long a step takes to turn into the card that asks, and back, on the folds' own
    curve (.yl-acc: 220ms, --nd-glide): a card opening as the step before it folds behind
    the run's line keeps step with it, so what's below moves one way. On a curve of its own
    (280ms) what's below dipped 22px up first, then went down. */
const ASK_MS = 220
const FOLD_EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'

/**
 * A step turning into the card that asks (`back`: the card turning back into a row), the
 * user's ask: it used to be simply there, and simply gone. The row's own box grows the
 * card's edge, grey and margins round it, the white comes up under the row, and the tray
 * with its question opens out below; back, the same undone, ending exactly on the row's
 * own place so nothing hops as the card's look is dropped.
 */
function morphAsk(el: HTMLElement, back: boolean): Animation[] {
  const paper = el.querySelector<HTMLElement>(':scope > .yl-tl__paper')
  const row = paper?.querySelector<HTMLElement>(':scope > .yl-tl__row')
  const tray = el.querySelector<HTMLElement>(':scope > .yl-tl__ask')
  if (!paper || !row || !tray || reducedMotion()) return []
  const ends = (a: Keyframe, b: Keyframe) => (back ? [b, a] : [a, b])
  const timing: KeyframeAnimationOptions = {
    duration: ASK_MS,
    easing: FOLD_EASE,
    fill: back ? 'forwards' : 'none',
  }
  const height = tray.getBoundingClientRect().height
  // A run's own row stands 1px clear of the next (chat.css); a helper's has no gap.
  const gap = el.matches('.yl-steps > .yl-acc > .yl-acc__inner > .yl-tl') ? 1 : 0
  return [
    // The row's own place: the 1px edge is there but clear, and taken back by the margin.
    el.animate(
      ends(
        {
          margin: `-1px -1px ${gap - 1}px`,
          borderColor: 'transparent',
          backgroundColor: 'transparent',
        },
        {},
      ),
      timing,
    ),
    paper.animate(
      ends({ padding: '0px', backgroundColor: 'transparent', boxShadow: 'none' }, {}),
      timing,
    ),
    row.animate(ends({ padding: '5px 8px' }, {}), timing),
    tray.animate(
      ends(
        { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 },
        { height: `${height}px`, minHeight: '0px', opacity: 1 },
      ),
      timing,
    ),
  ]
}

export function ToolRow({ chat, item, kids }: { chat: string; item: Tool; kids: Tool[] }) {
  const [opened, setOpened] = useOpen(item.id)
  const asking = item.state === 'asking'
  // The card it wears while it asks, kept until it has folded back into a row.
  const [card, setCard] = useState(asking)
  if (asking && !card) setCard(true)
  const root = useRef<HTMLDivElement>(null)
  const wasAsking = useRef(asking)
  const morphs = useRef<Animation[]>([])
  useLayoutEffect(() => {
    const el = root.current
    const was = wasAsking.current
    wasAsking.current = asking
    // Drawn already asking (a chat opened on a step that waits): it's simply there.
    if (!el || was === asking) return
    morphs.current.forEach((animation) => animation.cancel())
    morphs.current = morphAsk(el, !asking)
    if (asking) return
    const last = morphs.current[0]
    if (!last) return setCard(false)
    last.onfinish = () => setCard(false)
  }, [asking])
  // The card's look dropped: the row is on its own place, so what held it there lets go.
  useLayoutEffect(() => {
    if (card) return
    morphs.current.forEach((animation) => animation.cancel())
    morphs.current = []
  }, [card])
  const body = Boolean(item.hunks?.length || item.output || kids.length)
  const open = asking ? body : opened && body
  const Icon = ICONS[item.tool]
  const note = item.state === 'failed' ? 'Failed' : item.state === 'denied' ? 'Not allowed' : null
  return (
    <div className="yl-tl" ref={root} data-state={item.state} data-card={card || undefined}>
      <div className="yl-tl__paper">
        <button
          className="yl-tl__row yl-hov"
          aria-expanded={body ? Boolean(open) : undefined}
          disabled={!body || asking}
          onClick={() => setOpened(!opened)}
        >
          <span className="yl-tl__icon">
            {item.state === 'running' ? <RunningIcon kind="chase" /> : <Icon size={14} />}
          </span>
          {/* One baseline for both: the command's mono type sat a pixel off the title's. */}
          <span className="yl-tl__words">
            <span className="yl-tl__title">{item.title}</span>
            {item.detail && (
              <span className="yl-tl__detail" data-mono={item.tool === 'run' || undefined}>
                {item.detail}
              </span>
            )}
          </span>
          {item.helper && <HelperMeta helper={item.helper} />}
          {item.file && <Counts file={item.file} />}
          {note && <span className="yl-tl__note">{note}</span>}
          {body && !asking && <ChevronIcon className="yl-tl__chev" size={14} />}
        </button>
        <Fold open={Boolean(open)}>
          {item.hunks && item.hunks.length > 0 && <Patch hunks={item.hunks} />}
          {item.output && (
            <pre className="yl-tl__out">
              {item.output}
              {item.cut && <span className="yl-tl__cut">{'\n'}… and more</span>}
            </pre>
          )}
          {kids.length > 0 && (
            <div className="yl-tl__kids">
              {kids.map((kid) => (
                <ToolRow key={kid.id} chat={chat} item={kid} kids={[]} />
              ))}
            </div>
          )}
        </Fold>
      </div>
      {card && (
        // Answered, it stays as it folds away, out of reach.
        <div className="yl-tl__ask" inert={!asking}>
          <span className="yl-tl__q">{ASKS[item.tool]}</span>
          <button className="yl-set__btn" onClick={() => answerAsk(chat, item.id, false)}>
            Deny
          </button>
          {item.always && (
            <button
              className="yl-set__btn"
              onClick={() => answerAsk(chat, item.id, true, { always: true })}
            >
              {item.always}
            </button>
          )}
          <button
            className="yl-set__btn"
            data-ink=""
            onClick={() => answerAsk(chat, item.id, true)}
          >
            Allow
          </button>
        </div>
      )}
    </div>
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A run of steps in a few words: "Read 3 files, ran 2 commands, edited 1 file". */
function summary(tools: Tool[]) {
  const n = (kind: ChatToolKind) => tools.filter((tool) => tool.tool === kind).length
  const parts = [
    n('read') && `read ${plural(n('read'), 'file')}`,
    n('search') && `searched ${plural(n('search'), 'time')}`,
    n('edit') && `made ${plural(n('edit'), 'edit')}`,
    n('run') && `ran ${plural(n('run'), 'command')}`,
    n('web') && `went online ${plural(n('web'), 'time')}`,
    n('agent') && `started ${plural(n('agent'), 'helper')}`,
    n('other') && `used ${plural(n('other'), 'other tool')}`,
  ].filter(Boolean) as string[]
  const words = parts.join(', ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** How many steps of a run show without folding them into one line. */
const LOOSE = 3

/**
 * A run of the agent's steps, one under another. More than a few fold into one line saying
 * what they were, which opens them. The run the agent is in now (`live`) folds too (the
 * user's ask: a long turn was a wall of commands): its line counts the steps behind it and
 * the one under way stays in sight under it, each new step taking that place. A helper's
 * steps sit inside the step that started it. Thinking isn't drawn here: the line over the
 * chat box says what the agent is doing (ChatView's dock; the side chat's own line). Drawn
 * here too, it was a second word, and it came and went between every two commands (the
 * user: "the thinking text sometimes just disappears").
 */
export function Steps({
  chat,
  items,
  live,
}: {
  chat: string
  items: (Tool | Of<'thinking'>)[]
  live: boolean
}) {
  const [opened, setOpened] = useOpen(`steps:${items[0]?.id ?? ''}`)
  const tools = items.filter((item): item is Tool => item.kind === 'tool')
  const ids = new Set(tools.map((tool) => tool.id))
  const tops = tools.filter((tool) => !tool.parent || !ids.has(tool.parent))
  const kidsOf = (id: string) => tools.filter((tool) => tool.parent === id)
  // What goes behind the line: in a live run, the steps before the first one still under
  // way (commands run side by side, and a step that asks, stay in sight together), the
  // newest always in sight; a run that's over, all of it, unless a step in it still asks.
  const asking = tools.some((tool) => tool.state === 'asking')
  const unfinished = tops.findIndex((tool) => tool.state === 'running' || tool.state === 'asking')
  const count = live
    ? Math.min(unfinished < 0 ? tops.length : unfinished, tops.length - 1)
    : asking
      ? 0
      : tops.length
  const folds = tops.length > LOOSE && count > 0
  const behind = folds ? tops.slice(0, count) : []
  if (tops.length === 0) return null
  // Every step in one list, in order, each in a fold of its own that closes as it goes
  // behind the line (and opens with it). A step never moves to another parent: moved into
  // the line's fold, React remounted it, so a card that asked vanished mid-fold and the
  // run collapsed in one jolt (the user's report). Each part glides by itself.
  return (
    <div className="yl-steps">
      <StepFold open={folds}>
        <button
          className="yl-tl__row yl-hov yl-steps__sum"
          aria-expanded={opened}
          tabIndex={folds ? undefined : -1}
          onClick={() => setOpened(!opened)}
        >
          <span className="yl-tl__icon">
            <ChevronIcon className="yl-tl__chev" size={14} />
          </span>
          <span className="yl-tl__detail">{summary(behind.length ? behind : tops)}</span>
        </button>
      </StepFold>
      {tops.map((tool, i) => (
        <StepFold key={tool.id} open={!folds || opened || i >= count}>
          <ToolRow chat={chat} item={tool} kids={kidsOf(tool.id)} />
        </StepFold>
      ))}
    </div>
  )
}

/** A step's fold in a run (Steps). Always drawn, unlike `Fold`: a step that arrives is
    mounted then, in sight, and rises in once; mounted only as its fold first opened, a
    step went behind the line unseen and rose in again when the line was opened. */
function StepFold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="yl-acc" data-open={open || undefined} inert={!open}>
      <div className="yl-acc__inner">{children}</div>
    </div>
  )
}

/* ---------- Your message ---------- */

/* ---------- A message's own controls ---------- */

/** A small icon button with a hint. `hints`: the hints are there (only while the pointer
    is near: a hint is a popover, and a long chat would hold hundreds of them). */
export function Act({
  label,
  hints,
  onClick,
  children,
}: {
  label: string
  hints: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button className="yl-act yl-hov" aria-label={label} onClick={onClick}>
      {children}
      {hints && <Tip label={label} />}
    </button>
  )
}

/** Copies text, and says so for a moment: its icon turns into a check. */
function CopyAct({ text, hints }: { text: () => string; hints: boolean }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(false), 1400)
    return () => clearTimeout(timer)
  }, [done])
  return (
    <Act
      label={done ? 'Copied' : 'Copy'}
      hints={hints}
      onClick={() => {
        void navigator.clipboard.writeText(text()).then(
          () => setDone(true),
          () => {},
        )
      }}
    >
      <span className="yl-act__icon" key={String(done)}>
        {done ? <CheckIcon size={14} /> : <DuplicateIcon size={14} />}
      </span>
    </Act>
  )
}

/** Whether the pointer or the keys are on something, for what's only worth having then. */
function useNear() {
  const [near, setNear] = useState(false)
  return {
    near,
    on: {
      onPointerEnter: () => setNear(true),
      onPointerLeave: () => setNear(false),
      onFocus: () => setNear(true),
    },
  }
}

/** A message's bubble as Edit was pressed (the card opens out of it), and the room the
    message took (`space`: from its top to the next item's, else its height), from which
    what's below glides on and back. */
type Bubble = { width: number; height: number; space: number }

const EDIT_OPEN_MS = 340
const EDIT_SHUT_MS = 240
const EDIT_EASE = 'cubic-bezier(0.3, 0, 0, 1)'

/** Where an edit card stood as it closed onto the new words' bubble, for the message that
    takes its place (UserMessage): the chat may have shrunk under it as it was sent. */
let landing: { top: number; at: number } | null = null

/** The items after this one in the chat's column. */
const below = (el: Element) => {
  const all: HTMLElement[] = []
  for (let at = el.nextElementSibling; at; at = at.nextElementSibling)
    if (at instanceof HTMLElement) all.push(at)
  return all
}

/** How far up or down something is moved by its `translate` now (mid-glide, between two). */
const shiftOf = (el: Element) =>
  Number.parseFloat(getComputedStyle(el).translate.split(' ')[1] ?? '') || 0

/**
 * A message of yours being put in other words. The bubble itself opens out into the card:
 * its left end glides out to the card's width and its foot down over the tray, turning from
 * the bubble's grey to white with the cards' edge, while the words ride from where they
 * stood to the card's start (a bubble as wide as the card already: they don't move at all,
 * the field keeps the bubble's padding and so its lines). The tray comes in a beat behind:
 * an amber warning that sending removes what came after, Cancel and Send. Cancelling runs it
 * back onto the bubble. Enter sends, Shift+Enter is a new line, Escape cancels.
 *
 * Only the card is laid out again as it grows (the user found it laggy and jumpy: every
 * frame laid out the whole chat and drew again all the text below it, which moved). Its
 * holder (`.yl-edit__hold`) takes the card's full height at once, contained, and what's
 * below glides down from where it stood by `translate` (drawn once, moved by the
 * compositor). Closing, it glides back up, and stays there until the bubble is back in the
 * holder's place (`moved`: UserMessage lets it go in the same frame).
 */
function EditMessage({
  text,
  from,
  moved,
  onCancel,
  onSend,
}: {
  text: string
  from: Bubble | null
  /** What's below, gliding: UserMessage lets it go once the bubble is back. */
  moved: RefObject<Animation[]>
  onCancel: () => void
  onSend: (text: string) => void
}) {
  const [value, setValue] = useState(text)
  const [leaving, setLeaving] = useState(false)
  const hold = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // How far what's below moves: how much taller the card is than the message was.
  const lift = useRef(0)
  const ready = value.trim() !== ''

  /** The bubble opening into the card, or (`back`) the card closing onto the bubble: the
      one it came from, or (`onto`, sending) the new words' own. The card's contents keep
      the card's width throughout, held to its right, so nothing in them wraps anew as the
      box around them grows: the box is a window onto them. */
  const morph = (back: boolean, onto?: { width: number; height: number }) => {
    const holder = hold.current
    const el = root.current
    const inner = el?.querySelector<HTMLElement>('.yl-edit__in')
    const paper = el?.querySelector<HTMLElement>('.yl-edit__card')
    const field = el?.querySelector<HTMLElement>('.yl-edit__field')
    const tray = el?.querySelector<HTMLElement>('.yl-edit__tray')
    const bubble = onto ?? from
    if (!holder || !el || !inner || !paper || !field || !tray || !bubble || reducedMotion())
      return null
    const rest = below(holder)
    const scroller = holder.closest<HTMLElement>('.yl-thread__scroll')
    const column = holder.parentElement
    // Closing as it still opens: from where it's drawn now, not from the open card.
    const opening = el.getAnimations().some((animation) => animation.playState === 'running')
    const drawn = el.getBoundingClientRect()
    const shift = rest[0] ? shiftOf(rest[0]) : 0
    el.getAnimations({ subtree: true }).forEach((animation) => animation.cancel())
    moved.current.forEach((animation) => animation.cancel())
    const to = el.getBoundingClientRect()
    const start = back && opening ? drawn : to
    const ends = (a: Keyframe, b: Keyframe) => (back ? [b, a] : [a, b])
    const timing: KeyframeAnimationOptions = {
      duration: back ? EDIT_SHUT_MS : EDIT_OPEN_MS,
      easing: EDIT_EASE,
      fill: back ? 'forwards' : 'none',
    }
    // The holder is the card's height from the first frame, and nothing in it reaches out.
    holder.style.height = `${to.height}px`
    holder.dataset['morph'] = ''
    inner.style.width = `${inner.getBoundingClientRect().width}px`
    el.dataset['morph'] = ''
    // How much more room the card takes than the message did, as it is now (lines typed in
    // it count), whatever has scrolled since.
    if (from) {
      const top = holder.getBoundingClientRect().top
      const next = rest[0]?.getBoundingClientRect().top
      lift.current = (next != null ? next - top : to.height) - from.space
    }
    const box = el.animate(
      ends(
        {
          width: `${Math.min(bubble.width, to.width)}px`,
          height: `${bubble.height}px`,
          borderColor: 'transparent',
          // The bubble's own corners (chat.css: .yl-msg__bubble).
          ...(CSS.supports('corner-shape', 'squircle')
            ? { borderRadius: '22px', cornerShape: 'squircle' }
            : { borderRadius: '18px' }),
        },
        { width: `${start.width}px`, height: `${start.height}px` },
      ),
      timing,
    )
    paper.animate(ends({ backgroundColor: '#f3f4f6', boxShadow: 'none' }, {}), timing)
    field.animate(
      ends({ translate: `${Math.max(0, to.width - bubble.width)}px 0` }, { translate: '0 0' }),
      timing,
    )
    tray.animate(
      back
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 0, translate: '0 -4px' },
            { opacity: 1, translate: '0 0' },
          ],
      back
        ? { duration: 110, easing: 'ease', fill: 'forwards' }
        : { duration: 240, delay: 120, easing: EDIT_EASE, fill: 'backwards' },
    )
    // What's below: down from where it stood, or back up to where it will stand; sending,
    // it fades where it is, since sending takes it away.
    moved.current = rest.map((one) =>
      one.animate(
        onto
          ? [
              { translate: `0 ${shift}px`, opacity: 1 },
              { translate: `0 ${shift}px`, opacity: 0 },
            ]
          : back
            ? [{ translate: `0 ${shift}px` }, { translate: `0 ${-lift.current}px` }]
            : [{ translate: `0 ${-lift.current}px` }, { translate: '0 0' }],
        onto ? { duration: 180, easing: 'ease', fill: 'forwards' } : timing,
      ),
    )
    // Cancelling where the chat had scrolled into the card's room: once the card is gone the
    // scroller can't stay there and everything would drop at once (the user's "gap jump"),
    // so the column glides down by as much on the way, let go as the scroller gets there.
    if (back && !onto && scroller && column) {
      const most = Math.max(0, scroller.scrollHeight - lift.current - scroller.clientHeight)
      const over = Math.min(scroller.scrollTop - most, Math.max(0, lift.current))
      if (over > 0.5)
        moved.current.push(
          column.animate([{ translate: '0 0' }, { translate: `0 ${over}px` }], timing),
        )
    }
    if (!back)
      box.onfinish = () => {
        // Open: it's laid out as any card is again (it grows as you type).
        inner.style.width = ''
        delete el.dataset['morph']
        holder.style.height = ''
        delete holder.dataset['morph']
        moved.current = []
      }
    return box
  }

  // Before the first paint, so the card is never seen whole and then small.
  useLayoutEffect(() => {
    morph(false)
    // Only as it comes up.
  }, [])

  const cancel = () => {
    if (leaving) return
    setLeaving(true)
    const closing = morph(true)
    if (!closing) return onCancel()
    closing.onfinish = onCancel
    closing.oncancel = onCancel
  }

  /** The new words' bubble as the chat will draw it: as wide as they need, up to a bubble's
      widest, which is the card's. */
  const shapeOf = (words: string) => {
    const holder = hold.current
    if (!holder) return undefined
    const probe = document.createElement('div')
    probe.className = 'yl-msg__bubble'
    probe.textContent = words
    probe.style.cssText = `position: fixed; top: 0; left: 0; visibility: hidden; width: max-content; max-width: ${holder.getBoundingClientRect().width}px`
    holder.append(probe)
    const { width, height } = probe.getBoundingClientRect()
    probe.remove()
    return { width, height }
  }

  /** Sending closes the card onto the new words' bubble as what came after fades (it's
      taken away), and the message is sent once it's there: the chat then draws the same
      bubble in its place (the store's stand-in), simply there (the user saw the card
      vanish and the message rise in afresh). */
  const send = () => {
    const words = value.trim()
    if (!words || leaving) return
    setLeaving(true)
    setValue(words)
    let gone = false
    const go = () => {
      if (gone) return
      gone = true
      const top = root.current?.getBoundingClientRect().top
      landing = top == null ? null : { top, at: performance.now() }
      onSend(words)
    }
    const closing = morph(true, shapeOf(words))
    if (!closing) return go()
    closing.onfinish = go
    closing.oncancel = go
  }

  return (
    <div className="yl-edit__hold" ref={hold} data-stay="">
      <div className="yl-edit" ref={root} inert={leaving || undefined}>
        <div className="yl-edit__in">
          <div className="yl-edit__card">
            <textarea
              className="yl-edit__field"
              aria-label="Your message"
              value={value}
              rows={1}
              spellCheck
              ref={(field) => {
                if (!field || field.dataset['focused']) return
                field.dataset['focused'] = ''
                field.focus({ preventScroll: true })
                field.setSelectionRange(field.value.length, field.value.length)
              }}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  // Its own: not the chat's Escape, which stops the agent.
                  e.preventDefault()
                  e.stopPropagation()
                  cancel()
                } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  send()
                }
              }}
            />
          </div>
          <div className="yl-edit__tray">
            <p className="yl-edit__note" role="note">
              <WarningIcon size={14} />
              <span>
                <b>Sending removes everything after this message.</b> Files already changed stay as
                they are.
              </span>
            </p>
            <button className="yl-set__btn" onClick={cancel}>
              Cancel
            </button>
            <button className="yl-set__btn" data-ink="" disabled={!ready} onClick={send}>
              Send
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * A message of yours: a grey bubble on the right, its attachments as chips. Beside it,
 * under the pointer (or the keys), its controls: Copy; Edit, where the chat can go back
 * to before it (`canEdit`), for a message that's only text (an attachment itself isn't
 * kept, so it couldn't be sent again); Fork from here (`canFork`). Where the chat can't go
 * back, Edit puts the message in the chat box as a new one instead (refill.ts).
 */
export function UserMessage({
  chat,
  item,
  canEdit,
  canFork,
  onEdit,
  onFork,
  more,
  waits,
}: {
  /** The chat it's in: its pictures are read from there (Lightbox.tsx). */
  chat?: string
  item: Of<'user'>
  canEdit: boolean
  canFork: boolean
  /** Sends `text` in this message's place. */
  onEdit: (text: string) => void
  onFork: () => void
  /** More controls after Fork (TasteCode's: chat/Restore.tsx), given whether hints show. */
  more?: (hints: boolean) => ReactNode
  /** A message that waits: its controls and what its note says (TasteCode's: chat/Queued.tsx). */
  waits?: { acts: (hints: boolean) => ReactNode; note: string }
}) {
  const [editing, setEditing] = useState(false)
  // Back from editing, the bubble is simply there again: it doesn't rise in a second time;
  // nor does an edit's message, which the card closed onto.
  const [still, setStill] = useState(() => arrivesQuietly(item.id))
  const bubble = useRef<HTMLDivElement>(null)
  // An edit's message where its card closed: if the chat shrank under it as it was sent
  // (what came after went, and the scroller couldn't stay where it was), the column
  // glides from where the card stood rather than jumping.
  useLayoutEffect(() => {
    if (!arrivesQuietly(item.id) || !landing) return
    const { top, at } = landing
    landing = null
    const el = bubble.current
    const column = el?.closest<HTMLElement>('.yl-thread__col')
    if (!el || !column || performance.now() - at > 500 || reducedMotion()) return
    const shift = top - el.getBoundingClientRect().top
    if (Math.abs(shift) >= 0.5)
      column.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }], {
        duration: EDIT_OPEN_MS,
        easing: EDIT_EASE,
      })
    // Only as it comes.
  }, [])
  const [from, setFrom] = useState<Bubble | null>(null)
  // What's below while the edit card opens or closes (EditMessage): once the bubble is back
  // in its place, what's below is where it stood, so it's let go in that same frame.
  const moved = useRef<Animation[]>([])
  const shown = editing && canEdit
  useLayoutEffect(() => {
    if (shown) return
    moved.current.forEach((animation) => animation.cancel())
    moved.current = []
  }, [shown])
  const { near, on } = useNear()
  const plain = item.parts.every((part) => 'text' in part)
  let images = 0
  if (shown)
    return (
      <EditMessage
        text={wordsOf(item)}
        from={from}
        moved={moved}
        onCancel={() => setEditing(false)}
        onSend={(text) => {
          setEditing(false)
          onEdit(text)
        }}
      />
    )
  const edit = () => {
    const box = bubble.current?.getBoundingClientRect()
    const msg = bubble.current?.closest('.yl-msg')?.getBoundingClientRect()
    const next = bubble.current?.closest('.yl-msg')?.nextElementSibling?.getBoundingClientRect()
    setFrom(
      box && msg
        ? {
            width: box.width,
            height: box.height,
            space: next ? next.top - msg.top : msg.height,
          }
        : null,
    )
    setStill(true)
    setEditing(true)
  }
  return (
    <div
      className="yl-msg"
      data-item={item.id}
      data-queued={item.queued || undefined}
      data-still={still || undefined}
      {...on}
    >
      <div className="yl-msg__row">
        {!item.queued && (
          <div className="yl-msg__acts">
            <CopyAct text={() => wordsOf(item)} hints={near} />
            {plain && (
              <Act
                label={canEdit ? 'Edit' : 'Edit as new message'}
                hints={near}
                onClick={canEdit ? edit : () => refill(bubble.current, wordsOf(item))}
              >
                <PencilIcon size={14} />
              </Act>
            )}
            {canFork && (
              <Act label="Fork from here" hints={near} onClick={onFork}>
                <ForkIcon size={14} />
              </Act>
            )}
            {more?.(near)}
          </div>
        )}
        {item.queued && waits?.acts(near)}
        <div className="yl-msg__bubble" ref={bubble}>
          {item.parts.map((part, i) =>
            'text' in part ? (
              <span key={i}>{part.text}</span>
            ) : 'image' in part ? (
              <PictureChip key={i} chat={chat} picture={part} n={++images} />
            ) : (
              <span key={i} className="yl-msg__chip" title={part.file}>
                <FileIcon size={13} />
                {part.file}
              </span>
            ),
          )}
        </div>
      </div>
      {item.queued && (
        <span className="yl-msg__note">{waits?.note ?? 'Goes when this turn ends'}</span>
      )}
    </div>
  )
}

/**
 * A question from the agent: a card while it's open, its options as rows; answered, a quiet
 * line. Answering closes the card onto that line (the user's ask: it used to be gone at
 * once, and what came next hopped up): its box glides down to the line's height as its edge
 * and grey clear, the line fading in where it will stand.
 */
export function Question({ chat, item }: { chat: string; item: Of<'question'> }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [own, setOwn] = useState<Own>({})
  const done = item.state !== 'open'
  const root = useRef<HTMLElement>(null)
  const height = useRef(0)
  const closing = useRef<Animation | null>(null)
  const wasDone = useRef(done)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const was = wasDone.current
    wasDone.current = done
    if (done && !was && height.current && !reducedMotion()) {
      const now = el.getBoundingClientRect().height
      const card = {
        borderRadius: 'var(--yl-r-panel)',
        cornerShape: 'squircle',
        borderStyle: 'solid',
        overflow: 'clip',
      }
      closing.current = el.animate(
        [
          {
            ...card,
            height: `${height.current}px`,
            borderWidth: '1px',
            borderColor: 'var(--yl-th-edge)',
            backgroundColor: 'var(--yl-menu-tray)',
          },
          {
            ...card,
            height: `${now}px`,
            borderWidth: '0px',
            borderColor: 'transparent',
            backgroundColor: 'transparent',
          },
        ],
        { duration: 300, easing: GLIDE },
      )
    }
    // How tall it stands, for next time. (Not "while nothing animates": its entrance was
    // still running at the only commit before the answer, so this stayed 0 and the card
    // was gone at once.)
    if (closing.current?.playState !== 'running') height.current = el.getBoundingClientRect().height
  })
  if (done) {
    return (
      <section className="yl-q" data-done="" ref={root}>
        {item.state === 'skipped' ? (
          <span className="yl-q__line">Question skipped</span>
        ) : (
          item.questions.map((one) => (
            <span key={one.question} className="yl-q__line">
              {one.question} <b>{item.answers?.[one.question] ?? ''}</b>
            </span>
          ))
        )}
      </section>
    )
  }
  const answers = (from: Record<string, string[]>) => answersOf(item.questions, from, own)
  const send = (from: Record<string, string[]>) =>
    answerAsk(chat, item.id, true, { answers: answers(from) })
  // One question with one answer goes as soon as it's picked.
  const quick = item.questions.length === 1 && !item.questions[0]!.multi
  const complete = answeredAll(item.questions, picked, own)
  const pick = (question: string, label: string, multi: boolean) => {
    setOwn(afterPick(question, multi, own))
    const was = picked[question] ?? []
    const next = {
      ...picked,
      [question]: multi
        ? was.includes(label)
          ? was.filter((one) => one !== label)
          : [...was, label]
        : [label],
    }
    setPicked(next)
    if (quick) send(next)
  }
  return (
    <section className="yl-q" aria-label="A question from the agent" ref={root}>
      <div className="yl-q__card">
        {item.questions.map((one) => (
          <div key={one.question} className="yl-q__one" role="group" aria-label={one.question}>
            <p className="yl-q__ask">{one.question}</p>
            {one.options.map((option) => (
              <button
                key={option.label}
                className="yl-q__opt yl-hov"
                aria-pressed={(picked[one.question] ?? []).includes(option.label)}
                onClick={() => pick(one.question, option.label, one.multi)}
              >
                <span className="yl-q__mark" data-multi={one.multi || undefined} aria-hidden />
                <span className="yl-q__label">{option.label}</span>
                {option.detail && <span className="yl-q__detail">{option.detail}</span>}
              </button>
            ))}
            {one.other && (
              <OwnAnswer
                question={one}
                own={own}
                onChange={(next) => {
                  const after = withOwn(one, next, picked, own)
                  setPicked(after.picked)
                  setOwn(after.own)
                }}
                onEnter={() => complete && send(picked)}
              />
            )}
          </div>
        ))}
      </div>
      <div className="yl-q__tray">
        <span className="yl-tl__q">{trayWords(item.questions, quick)}</span>
        <button className="yl-set__btn" onClick={() => answerAsk(chat, item.id, false)}>
          Skip
        </button>
        {(!quick || ownChosen(item.questions[0]!, own)) && (
          <button
            className="yl-set__btn"
            data-ink=""
            disabled={!complete}
            onClick={() => send(picked)}
          >
            Answer
          </button>
        )}
      </div>
    </section>
  )
}

/* ---------- The turn's end ---------- */

// A changed file's path is from the chat's folder (with /), or a full one (with \ on Windows).
const nameOf = baseName
const dirOf = dirName

function FileRow({ id, file, hunks }: { id: string; file: ChatFile; hunks: ChatHunk[] }) {
  const [open, setOpen] = useOpen(id)
  const has = hunks.length > 0
  return (
    <>
      <button
        className="yl-files__row yl-hov"
        aria-expanded={has ? open : undefined}
        disabled={!has}
        onClick={() => setOpen(!open)}
      >
        <span className="yl-files__name">{nameOf(file.path)}</span>
        <span className="yl-files__dir">{dirOf(file.path)}</span>
        {file.created && <span className="yl-files__new">New</span>}
        <Counts file={file} />
        {has && <ChevronIcon className="yl-tl__chev" size={14} />}
      </button>
      <Fold open={open}>
        <Patch hunks={hunks} />
      </Fold>
    </>
  )
}

/**
 * A turn's end: the files it changed (each opens to its change; on the last turn, what to
 * do with them: look them over, commit, open a pull request, which ask the agent to), then
 * a quiet line saying how it went.
 */
export function Turn({
  item,
  patches,
  last,
  busy,
  pr,
  said,
  onFork,
  onChanges,
  onSay,
  more,
  undo,
}: {
  item: Of<'turn'>
  /** The turn's changes, by file. */
  patches: Map<string, ChatHunk[]>
  /** The chat's newest turn: its files can be acted on. */
  last: boolean
  /** The agent is working: nothing more can be asked of it from here. */
  busy: boolean
  pr: { url: string; number: number } | undefined
  /** What the agent wrote this turn, for Copy (nothing: no Copy). */
  said: string
  /** Forks the chat from the end of this turn; none where that can't be done. */
  onFork: (() => void) | null
  onChanges: () => void
  onSay: (text: string) => void
  /** More controls after Fork (TasteCode's: chat/Restore.tsx), given whether hints show. */
  more?: (hints: boolean) => ReactNode
  /** Undo for its files, after Review changes (TasteCode's: chat/Restore.tsx). */
  undo?: ReactNode
}) {
  const { near, on } = useNear()
  const added = item.files.reduce((sum, file) => sum + file.added, 0)
  const removed = item.files.reduce((sum, file) => sum + file.removed, 0)
  return (
    <>
      {item.files.length > 0 && (
        <section className="yl-files" aria-label="Files changed">
          <div className="yl-files__card">
            <div className="yl-files__head">
              <ChangesIcon size={14} />
              <span className="yl-files__title">{plural(item.files.length, 'file')} changed</span>
              <Counts file={{ added, removed }} />
            </div>
            {item.files.map((file) => (
              <FileRow
                key={file.path}
                id={`file:${item.id}:${file.path}`}
                file={file}
                hunks={patches.get(file.path) ?? []}
              />
            ))}
          </div>
          {last && (
            <div className="yl-files__tray">
              <button className="yl-set__btn" onClick={onChanges}>
                Review changes
              </button>
              {undo}
              <span className="yl-files__gap" />
              <button className="yl-set__btn" disabled={busy} onClick={() => onSay(COMMIT)}>
                Commit
              </button>
              {pr ? (
                <button className="yl-set__btn" onClick={() => openLink(pr.url)}>
                  Pull request #{pr.number}
                  <ExternalIcon size={12} />
                </button>
              ) : (
                <button
                  className="yl-set__btn"
                  data-ink=""
                  disabled={busy}
                  onClick={() => onSay(PULL_REQUEST)}
                >
                  Create PR
                </button>
              )}
            </div>
          )}
        </section>
      )}
      <p className="yl-turn" data-state={item.state} {...on}>
        {item.state === 'failed' ? (
          <>
            <FailedIcon />
            <span className="yl-turn__error">{item.error ?? 'The turn ended on an error.'}</span>
            {last && (
              <button
                className="yl-set__btn"
                disabled={busy}
                onClick={() => onSay('Try that again.')}
              >
                Try again
              </button>
            )}
          </>
        ) : item.state === 'stopped' ? (
          `Stopped after ${took(item.ms)}`
        ) : (
          `Worked for ${took(item.ms)}${item.tokens ? ` · ${count(item.tokens)} tokens` : ''}`
        )}
        {(said || onFork || more) && (
          <span className="yl-turn__acts">
            {said && <CopyAct text={() => said} hints={near} />}
            {onFork && (
              <Act label="Fork from here" hints={near} onClick={onFork}>
                <ForkIcon size={14} />
              </Act>
            )}
            {more?.(near)}
          </span>
        )}
      </p>
    </>
  )
}

/** A reply that asks for nothing more. */
const DECLINES = /^(not now|no|no,? thanks?|later|skip|leave it)\b/i

/**
 * The end-of-turn box: where things stand, on a white card, and, when the next move is
 * yours, one question on the tray under it with the replies as buttons (a reply is sent as
 * your message). The cross puts it away.
 */
export function WrapBox({
  chat,
  item,
  onSay,
}: {
  chat: string
  item: Of<'wrap'>
  onSay: (text: string) => void
}) {
  const box = useRef<HTMLElement>(null)
  const [leaving, setLeaving] = useState(false)
  // Put away: it sinks back and fades, then its room folds up (the column's 14px gap with
  // it), so nothing under or over it jumps; only then is it gone.
  const away = () => {
    const el = box.current
    if (leaving) return
    setLeaving(true)
    if (!el || reducedMotion()) return dismissWrap(chat, item.id)
    el.style.overflow = 'clip'
    el.animate(
      [
        { opacity: 1, scale: 1, translate: '0 0' },
        { opacity: 0, scale: 0.98, translate: '0 4px' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
    )
    // Its edge folds with it: a box can't be shorter than its borders, so with them left it
    // ended two pixels tall and everything under it hopped up as it was taken out.
    const fold = el.animate(
      [
        {
          height: `${el.getBoundingClientRect().height}px`,
          marginTop: '0px',
          borderTopWidth: '1px',
          borderBottomWidth: '1px',
        },
        { height: '0px', marginTop: '-14px', borderTopWidth: '0px', borderBottomWidth: '0px' },
      ],
      { duration: 260, delay: 110, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
    )
    fold.onfinish = () => dismissWrap(chat, item.id)
  }
  return (
    <section
      ref={box}
      className="yl-wrap"
      aria-label="Where things stand"
      inert={leaving || undefined}
    >
      <div className="yl-wrap__card">
        <p className="yl-wrap__recap">{item.recap}</p>
        <button className="yl-wrap__close yl-hov" aria-label="Dismiss" onClick={away}>
          <CloseIcon size={14} />
        </button>
      </div>
      {item.ask && (
        <div className="yl-wrap__tray">
          <span className="yl-wrap__ask">{item.ask}</span>
          {(item.replies ?? []).map((reply, i) => (
            <button
              key={reply}
              className="yl-set__btn"
              data-ink={i === 0 ? '' : undefined}
              // A reply is sent as your message; one that only declines puts the box away.
              onClick={() => (DECLINES.test(reply) ? away() : onSay(reply))}
            >
              {reply}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

export function Notice({ item }: { item: Of<'notice'> }) {
  return (
    <p className="yl-note" data-tone={item.tone}>
      {item.text}
    </p>
  )
}
