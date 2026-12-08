/**
 * The model picker, from the model's name in the chat box's row. Built like Yolren's other
 * menus (the profile menu's sheet: a white card on a grey tray, 28px rows, the highlight
 * placed on the row you're on at once) and made for many providers, where the lab's tabs
 * along the top would run out of room:
 *
 * - Search, a soft field at the top (its top corners running parallel to the card's),
 *   where focus starts: typing finds a model straight away, across every provider (names
 *   that start with it first, then names holding it, then the models of providers whose
 *   name holds it), its match in ink, the first one lit so Enter picks it. Escape clears
 *   the search; a second Escape closes.
 * - Pinned: the models you pinned, in the order you pinned them, kept on this machine.
 * - Recent: the last few models you picked (not the pinned ones, which are above).
 * - Providers: a row each (its logo, its name, how many models), all closed to start,
 *   the one whose model is in use marked with a dot. Each opens downwards in place to its
 *   models, which hang from its logo by a guide line that curves into each. The list
 *   scrolls past a cap.
 * - The tray: Connect a provider (a placeholder for now).
 *
 * Pinning: the pin at a model's end (under the pointer or the keys, and always once
 * pinned), ⌘P on the model you're on, or dragging a model up: a field opens at the top of
 * the list, and dropping on it pins the model (or unpins one that's pinned); dropped
 * anywhere else it slides back. A pin pushes upright and fills as it's pinned, and the
 * model flies into Pinned (from where you dropped it), the other rows sliding to make
 * room.
 *
 * Rest on a model a moment and an info card grows out beside the sheet (right if there's
 * room, else left): its logo, name and provider, how it rates for intelligence and speed,
 * its context window, and the keys to use or pin it. Once it's up it follows you from
 * model to model, gliding to each; only what changes moves (the name and provider roll in
 * the way you moved, the logo cross-fades, the bars fill or empty one by one).
 *
 * Keys, all from the search field: ↑ ↓ move, → opens a provider and ← closes it (or goes
 * back up to it from one of its models), Enter picks, ⌘P pins, Escape clears or closes,
 * Tab closes. A click elsewhere, or the window losing focus or resizing, closes it too.
 * Styles: desktop.css (.yl-dd, .yl-mp, .yl-mpi).
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { PinIcon, PlusIcon, SearchIcon } from './icons'
import { FastRow, fastTierOf, toggleFast } from './features/agentset/fast'
import { useAgents } from './agents'
import {
  loadPinned,
  loadRecent,
  pinModel,
  rememberModel,
  usable,
  type Entry,
  type Provider,
} from './models'
import { reducedMotion } from './pages/motion'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { ProviderLogo } from './ProviderLogo'
import { light } from './menu'
import { glideHeight } from './glide'
import { askSettings } from './settingsAsk'

/** How long the fade-out takes before it's removed (desktop.css matches). */
const EXIT_MS = 100
const WIDTH = 296
/** From the sheet's left edge to where its labels start (its padding, the row's, an icon
    and the gap after it), and from the model button's edge to where its name starts: so
    the names line up. */
const LABEL_IN = 4 + 10 + 16 + 9
const ANCHOR_TEXT_IN = 10
/** The gap to the button, and the least room kept to the window's edges. */
const GAP = 6
const EDGE = 8
/** The least height its list is cut down to, to fit beside the button: about six rows. */
const LIST_MIN = 168
/** The menus' curve: quick away, soft landing. */
const EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
/** A search or a pin changing the list's height: it glides there. */
const RESIZE = { duration: 220, easing: EASE }
/** Rows sliding to their new places when a pin moves things about; a new one fading in. */
const SHIFT = { duration: 340, easing: EASE }
const ARRIVE = { duration: 220, easing: 'ease-out' }
const LEAVE = { duration: 200, easing: 'ease-in', fill: 'forwards' } as const
/** The info card: its width, its gap to the sheet, how long you rest on a model before it
    comes up, how long it lingers once you've left the models, and its glide between rows. */
const CARD_W = 244
const CARD_GAP = 8
const CARD_DELAY = 120
const CARD_GRACE = 120
const CARD_GLIDE = { duration: 240, easing: EASE }
/** How far a pressed model moves before it's being dragged. */
const DRAG_START = 4
const MAC = navigator.userAgent.includes('Mac')

/** Where it hangs, and (when the window is short) how tall its list may get. */
type Place = {
  left: number
  top?: number
  bottom?: number
  side: 'below' | 'above'
  cap?: number
}

type Where = 'pinned' | 'recent' | 'list' | 'found'
type Row =
  | { key: string; kind: 'model'; entry: Entry; where: Where }
  | { key: string; kind: 'provider'; provider: Provider }
  | { key: string; kind: 'connect' }
  | { key: string; kind: 'fast' }

/** A model being dragged: which row it came from, and whether it's over the pin field. */
type Drag = { entry: Entry; where: Where; key: string; over: boolean }

const modelKey = (entry: Entry, where: Where) => `${where === 'list' ? 'model' : where}:${entry.id}`

/** What a search finds: names that start with it (or a word in them does) first, then
    names that hold it, then the models of providers whose name holds it. */
function find(query: string, models: Entry[]): Entry[] {
  const q = query.trim().toLowerCase()
  const rank = (entry: Entry) => {
    const name = entry.name.toLowerCase()
    if (name.split(/[\s-]+/).some((word) => word.startsWith(q))) return 0
    if (name.includes(q)) return 1
    if (entry.provider.name.toLowerCase().includes(q)) return 2
    return -1
  }
  return models
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((found) => found.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((found) => found.entry)
}

/** What the list held just before a pin moved things: where each row and heading was,
    with a copy of it (for one that goes, to fade out where it was). */
type Before = Map<string, { box: DOMRect; copy?: HTMLElement }>

/** Where a row was before things moved, and under which key: its own place, or (a model
    that moved section) where the same model was in another. */
function before(from: Before, key: string) {
  if (from.has(key)) return { key, box: from.get(key)!.box }
  const split = key.indexOf(':')
  const kind = key.slice(0, split)
  const model = key.slice(split + 1)
  if (kind === 'provider' || kind === 'heading') return undefined
  for (const where of ['pinned', 'recent', 'model', 'found']) {
    const there = from.get(`${where}:${model}`)
    if (there) return { key: `${where}:${model}`, box: there.box }
  }
  return undefined
}

/** A rating out of five: five short bars, the first `value` of them in ink. Moving to
    another model, they fill or empty one after another: lit ones from the left, emptied
    ones from the right, so the bar grows or shrinks towards its new length. */
function Meter({ value }: { value: number }) {
  return (
    <span className="yl-mpi__meter" role="img" aria-label={`${value} of 5`}>
      {[0, 1, 2, 3, 4].map((step) => {
        const on = step < value
        const delay = (on ? step : 4 - step) * 34
        return (
          <span
            key={step}
            data-on={on ? '' : undefined}
            style={{ transitionDelay: `${delay}ms` }}
          />
        )
      })}
    </span>
  )
}

/**
 * The info card's logo. Another provider's comes in small and soft over the old one,
 * which shrinks and fades away under it at the same time, so it never pops. The first
 * one, with the card, just shows.
 */
function CardLogo({ provider }: { provider: Provider }) {
  const [marks, setMarks] = useState([{ provider, key: 0, out: false }])
  const last = useRef({ id: provider.id, key: 0 })
  useLayoutEffect(() => {
    if (provider.id === last.current.id) return
    const key = last.current.key + 1
    last.current = { id: provider.id, key }
    setMarks((all) => [
      ...all.filter((mark) => !mark.out).map((mark) => ({ ...mark, out: true })),
      { provider, key, out: false },
    ])
    // The old one goes when its fade ends; this catches it if that end never comes.
    const gone = window.setTimeout(
      () => setMarks((all) => all.filter((mark) => !mark.out || mark.key > key)),
      260,
    )
    return () => window.clearTimeout(gone)
  }, [provider])
  return (
    <span className="yl-mpi__logo">
      {marks.map((mark) => (
        <span
          key={mark.key}
          className="yl-mpi__mark"
          data-fresh={mark.key > 0 ? '' : undefined}
          data-out={mark.out ? '' : undefined}
          onAnimationEnd={() => {
            if (mark.out) setMarks((all) => all.filter((other) => other.key !== mark.key))
          }}
        >
          <ProviderLogo src={mark.provider.logo} />
        </span>
      ))}
    </span>
  )
}

/** A name with the part a search matched in ink. */
function Marked({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase()
  const at = q ? text.toLowerCase().indexOf(q) : -1
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <span className="yl-mp__match">{text.slice(at, at + q.length)}</span>
      {text.slice(at + q.length)}
    </>
  )
}

export function ModelPicker({
  open,
  fromKeys,
  anchor,
  value,
  onSelect,
  onClose,
}: {
  open: boolean
  /** Opened from the keyboard: the model in use starts lit. */
  fromKeys: boolean
  /** The model button: the picker hangs from it and ignores clicks on it. */
  anchor: RefObject<HTMLElement | null>
  /** The model in use. */
  value: string
  onSelect: (id: string) => void
  /** `returnFocus`: put focus back on the model button (closing from the keyboard). */
  onClose: (returnFocus: boolean) => void
}) {
  const id = useId()
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [active, setActive] = useState<string | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  // The info card: the model it's about (and that model's row), and whether it's up. It
  // stays drawn while the sheet is, so it can come and go.
  // `dir`: which way you moved to it (down 1, up -1), for its details to roll that way.
  const [card, setCard] = useState<{ entry: Entry; key: string; dir: 1 | -1 } | null>(null)
  // Counts its showings, so each starts fresh (its details only roll between models).
  const [cardRun, setCardRun] = useState(0)
  const [cardShown, setCardShown] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const listLight = useRef<HTMLSpanElement>(null)
  const trayLight = useRef<HTMLSpanElement>(null)
  // The list's height as last drawn, for gliding from it when the list changes.
  const viewHeight = useRef(0)
  // The highlight just moved by the keys: bring its row into view.
  const byKeys = useRef(false)
  const cardEl = useRef<HTMLDivElement>(null)
  const cardTimer = useRef<number | undefined>(undefined)
  // Whether the card has a place yet this showing (the first goes straight there), and its
  // glide to the latest row.
  const cardPlaced = useRef(false)
  const cardGlide = useRef<Animation | null>(null)
  // Where everything in the list was just before a pin moved things, and the row whose pin
  // pushes in: read once the list has redrawn (the slide to new places).
  const flipFrom = useRef<Before | null>(null)
  const popPin = useRef<string | null>(null)
  // Dragging: whether one's under way (for the rows' hover), whether the press that just
  // ended was a drag (so it doesn't also pick), where the model was taken hold of and the
  // pointer is, the floating copy, and the field to drop it on.
  const dragging = useRef(false)
  const dragged = useRef(false)
  const grab = useRef({ dx: 0, dy: 0, w: 0, x: 0, y: 0 })
  const ghost = useRef<HTMLDivElement>(null)
  const dropField = useRef<HTMLDivElement>(null)
  // The last drag, so the field keeps its words while it folds away.
  const [lastDrag, setLastDrag] = useState<Drag | null>(null)

  // Only the models of the agents you're signed in to (models.ts: usable); before the first
  // full roster is in, those already known to be ready, filling in as they answer.
  const { agents, known, complete } = useAgents()
  const providers = usable(agents, known, complete)
  const models: Entry[] = providers.flatMap((provider) =>
    provider.models.map((model) => ({ ...model, provider })),
  )
  const searching = query.trim() !== ''
  const found = searching ? find(query, models) : []
  const entriesOf = (ids: string[]) =>
    ids.flatMap((mid) => models.filter((model) => model.id === mid))
  const pinnedEntries = entriesOf(pinned)
  const recentEntries = entriesOf(recent.filter((mid) => !pinned.includes(mid)))

  // The rows you can reach, in order: what the keys step through.
  const rows: Row[] = searching
    ? found.map((entry): Row => ({
        key: modelKey(entry, 'found'),
        kind: 'model',
        entry,
        where: 'found',
      }))
    : [
        ...pinnedEntries.map((entry): Row => ({
          key: modelKey(entry, 'pinned'),
          kind: 'model',
          entry,
          where: 'pinned',
        })),
        ...recentEntries.map((entry): Row => ({
          key: modelKey(entry, 'recent'),
          kind: 'model',
          entry,
          where: 'recent',
        })),
        ...providers.flatMap((provider): Row[] => [
          { key: `provider:${provider.id}`, kind: 'provider', provider },
          ...(opened.has(provider.id)
            ? provider.models.map((model): Row => ({
                key: `model:${model.id}`,
                kind: 'model',
                entry: { ...model, provider },
                where: 'list',
              }))
            : []),
        ]),
      ]
  if (fastTierOf(value)) rows.push({ key: 'fast', kind: 'fast' })
  rows.push({ key: 'connect', kind: 'connect' })

  // Mounted while open; on close it fades out, then goes. Each opening starts afresh: no
  // search, every provider closed.
  useEffect(() => {
    if (open) {
      const inUse = models.find((model) => model.id === value)
      const remembered = loadRecent()
      const pins = loadPinned()
      setShown(true)
      setClosing(false)
      setPlace(null)
      setQuery('')
      setRecent(remembered)
      setPinned(pins)
      setOpened(new Set())
      setDrag(null)
      setActive(
        !fromKeys || !inUse
          ? null
          : pins.includes(inUse.id)
            ? `pinned:${inUse.id}`
            : remembered.includes(inUse.id)
              ? `recent:${inUse.id}`
              : `provider:${inUse.provider.id}`,
      )
      return
    }
    setClosing(true)
    const fade = window.setTimeout(() => {
      setShown(false)
      setClosing(false)
    }, EXIT_MS)
    return () => window.clearTimeout(fade)
  }, [open, fromKeys])

  // Inside the app's shell, so its tokens apply.
  useLayoutEffect(() => {
    if (shown) setHost(anchor.current?.closest<HTMLElement>('.nd') ?? null)
  }, [shown, anchor])

  // Once it's drawn (unseen), measure it and hang it from the button, before paint, its
  // names in line with the button's. Below if it fits; else below with its list cut down
  // to the room there (it scrolls anyway), if that leaves a fair list; the same above
  // (held by its bottom edge, so it grows upwards); else below, slid up to stay in the
  // window.
  useLayoutEffect(() => {
    if (!shown || !host || place) return
    const at = anchor.current?.getBoundingClientRect()
    const box = sheet.current
    const list = view.current
    if (!at || !box || !list) return
    const left = Math.round(
      Math.min(Math.max(at.left + ANCHOR_TEXT_IN - LABEL_IN, EDGE), innerWidth - WIDTH - EDGE),
    )
    const height = box.offsetHeight
    // Everything but the list: the search, the tray.
    const frame = height - list.offsetHeight
    const below = Math.round(at.bottom + GAP)
    const roomBelow = innerHeight - EDGE - below
    const roomAbove = at.top - GAP - EDGE
    const bottom = Math.round(innerHeight - at.top + GAP)
    if (height <= roomBelow) setPlace({ left, top: below, side: 'below' })
    else if (roomBelow - frame >= LIST_MIN) {
      setPlace({ left, top: below, side: 'below', cap: Math.floor(roomBelow - frame) })
    } else if (height <= roomAbove) setPlace({ left, bottom, side: 'above' })
    else if (roomAbove - frame >= LIST_MIN) {
      setPlace({ left, bottom, side: 'above', cap: Math.floor(roomAbove - frame) })
    } else {
      const top = Math.max(EDGE, Math.min(below, innerHeight - EDGE - height))
      setPlace({ left, top: Math.round(top), side: 'below' })
    }
  })

  // Placed: focus goes to the search.
  useEffect(() => {
    if (open && place) input.current?.focus({ preventScroll: true })
  }, [open, place])

  // A click elsewhere, or the window losing focus or resizing, closes it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (sheet.current?.contains(target) || anchor.current?.contains(target)) return
      onClose(false)
    }
    const dismiss = () => onClose(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, anchor, onClose])

  // The list's height as it's drawn, opening providers and all.
  useEffect(() => {
    const box = view.current
    if (!box) return
    const watch = new ResizeObserver(() => {
      viewHeight.current = box.getBoundingClientRect().height
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [shown, host])

  // A search or a pin changed the list: its height glides from where it's drawn to where
  // it rests now (glide.ts: typing on mid-glide, it jumped as each glide ended). Hung above
  // the button, though, the sheet is held by its bottom edge, so a list narrowing as you
  // typed pulled the search field down under your typing (the user's "still jumps"): there
  // a search keeps the list at least as tall as it was, and only grows it.
  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    if (!searching) box.style.minHeight = ''
    else if (place?.side === 'above' && !box.style.minHeight)
      box.style.minHeight = `${viewHeight.current}px`
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [query, pinned.join()])

  // The highlight on the row you're on: the list's or the tray's. Moved by the keys, its
  // row is brought into view.
  useLayoutEffect(() => {
    const row = active && sheet.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)
    light(listLight.current, row && row.closest('.yl-mp__list') ? row : null)
    light(trayLight.current, row && row.closest('.yl-dd__tray') ? row : null)
    if (row && byKeys.current) row.scrollIntoView({ block: 'nearest' })
    byKeys.current = false
  })

  // After a pin: every row and heading slides from where it was to where it is now (a
  // model that changed section flies there from its old place, or from where it was
  // dropped), anything new fades in, anything gone (a section's heading once it's empty,
  // a model that's left) fades and lifts away where it was as the rest closes up under
  // it, the highlight rides along with its row, and the new pin pushes in.
  useLayoutEffect(() => {
    const from = flipFrom.current
    const pop = popPin.current
    flipFrom.current = null
    popPin.current = null
    const list = sheet.current?.querySelector('.yl-mp__list')
    if (!from || !list || reducedMotion()) return
    let litShift = 0
    // The old places taken up by a row now: whatever's left over has gone.
    const used = new Set<string>()
    for (const item of list.querySelectorAll<HTMLElement>('[data-flip]')) {
      const now = item.getBoundingClientRect()
      if (!now.height) continue
      const key = item.dataset['flip']!
      const match = before(from, key)
      if (match) used.add(match.key)
      const was = match?.box
      if (!was) {
        item.animate(
          [
            { opacity: 0, translate: '0 -4px' },
            { opacity: 1, translate: '0 0' },
          ],
          ARRIVE,
        )
        continue
      }
      const dx = was.left - now.left
      const dy = was.top - now.top
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      if (key === active) litShift = dy
      // One flying past the others goes over them.
      if (Math.abs(dy) > now.height) item.style.zIndex = '2'
      item.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], SHIFT).finished.then(
        () => (item.style.zIndex = ''),
        () => (item.style.zIndex = ''),
      )
    }
    if (litShift) {
      listLight.current?.animate([{ translate: `0 ${litShift}px` }, { translate: '0 0' }], SHIFT)
    }
    const origin = list.getBoundingClientRect()
    for (const [key, { box, copy }] of from) {
      if (used.has(key) || !copy) continue
      Object.assign(copy.style, {
        position: 'absolute',
        left: `${box.left - origin.left}px`,
        top: `${box.top - origin.top}px`,
        width: `${box.width}px`,
        margin: '0',
        zIndex: '1',
        pointerEvents: 'none',
      })
      list.append(copy)
      copy
        .animate(
          [
            { opacity: 1, translate: '0 0', scale: 1 },
            { opacity: 0, translate: '0 -4px', scale: 0.97 },
          ],
          LEAVE,
        )
        .finished.then(
          () => copy.remove(),
          () => copy.remove(),
        )
    }
    if (pop) {
      list
        .querySelector(`[data-row="${pop}"] .yl-pin`)
        ?.animate([{ scale: 0.55 }, { scale: 1.12, offset: 0.6 }, { scale: 1 }], {
          duration: 420,
          easing: 'cubic-bezier(0.3, 0, 0.2, 1)',
        })
    }
  })

  // The model you're on, by pointer or keys: what the info card is about.
  const lit = rows.find((row) => row.key === active)
  const litModel = lit?.kind === 'model' ? lit : null

  // The info card comes up once you've rested on a model a moment, then follows you from
  // model to model at once; off the models, it goes after a short grace, so crossing a
  // heading between two models doesn't make it blink. Closing the sheet takes it at once.
  useEffect(() => {
    window.clearTimeout(cardTimer.current)
    if (!open) {
      setCardShown(false)
      return
    }
    if (litModel) {
      const { entry, key } = litModel
      const at = (rowKey?: string) => rows.findIndex((row) => row.key === rowKey)
      if (cardShown) {
        setCard((now) => ({ entry, key, dir: now && at(key) < at(now.key) ? -1 : 1 }))
      } else {
        cardTimer.current = window.setTimeout(() => {
          setCard({ entry, key, dir: 1 })
          setCardRun((run) => run + 1)
          setCardShown(true)
        }, CARD_DELAY)
      }
    } else if (cardShown) {
      cardTimer.current = window.setTimeout(() => setCardShown(false), CARD_GRACE)
    }
    return () => window.clearTimeout(cardTimer.current)
  }, [litModel?.key, open, cardShown])

  // The card beside the sheet, level with its model's row (kept in the window): right of
  // the sheet if there's room, else left. Its first place this showing it takes at once
  // (it grows in there); after that it glides from row to row, from wherever it is.
  useLayoutEffect(() => {
    const box = cardEl.current
    if (!box || !cardShown || !card) {
      if (!cardShown) cardPlaced.current = false
      return
    }
    const row = sheet.current?.querySelector<HTMLElement>(`[data-row="${card.key}"]`)
    const edge = sheet.current?.getBoundingClientRect()
    if (!row || !edge) return
    const right = edge.right + CARD_GAP + CARD_W <= innerWidth - EDGE
    const left = right ? edge.right + CARD_GAP : edge.left - CARD_GAP - CARD_W
    // Where its row rests: a row still sliding into place after a pin is measured where
    // it's going, not where it is this frame, or the card would settle short of it.
    const sliding = getComputedStyle(row).translate.split(' ')[1]
    const rests = row.getBoundingClientRect().top - (sliding ? parseFloat(sliding) : 0)
    const top = Math.min(Math.max(rests - 12, EDGE), innerHeight - EDGE - box.offsetHeight)
    box.style.left = `${Math.round(left)}px`
    box.dataset['side'] = right ? 'right' : 'left'
    const y = `translateY(${Math.round(top)}px)`
    if (!cardPlaced.current || reducedMotion()) {
      cardGlide.current?.cancel()
      box.style.transform = y
      cardPlaced.current = true
      return
    }
    if (box.style.transform === y) return
    const from = getComputedStyle(box).transform
    cardGlide.current?.cancel()
    box.style.transform = y
    cardGlide.current = box.animate([{ transform: from }, { transform: y }], CARD_GLIDE)
  })

  /** Notes where everything in the list is, for the slide once a pin has moved it about.
      `drop`: where a dragged model was let go, for it to fly into Pinned from there. */
  const flip = (drop?: { model: string; at: DOMRect }) => {
    const list = sheet.current?.querySelector('.yl-mp__list')
    if (!list) return
    const from: Before = new Map()
    for (const item of list.querySelectorAll<HTMLElement>('[data-flip]')) {
      const box = item.getBoundingClientRect()
      if (!box.height) continue
      // A still copy, to fade out in its place if it's gone after the change.
      const copy = item.cloneNode(true) as HTMLElement
      for (const name of ['id', 'data-flip', 'data-row', 'data-lit', 'data-dragged', 'role']) {
        copy.removeAttribute(name)
      }
      copy.setAttribute('aria-hidden', 'true')
      copy.inert = true
      from.set(item.dataset['flip']!, { box, copy })
    }
    if (drop) from.set(`pinned:${drop.model}`, { box: drop.at })
    flipFrom.current = from
  }

  /**
   * Pins or unpins a model. `follow` (from the keys) keeps you on it where it moves, into
   * or out of Pinned; from the pointer the highlight waits for the pointer. `drop`: it was
   * dragged and let go there.
   */
  const togglePin = (entry: Entry, where: Where, follow: boolean, drop?: DOMRect) => {
    const model = entry.id
    flip(drop && { model, at: drop })
    const next = pinModel(model, !pinned.includes(model))
    setPinned(next)
    const on = next.includes(model)
    if (on) popPin.current = searching ? `found:${model}` : `pinned:${model}`
    if (!follow) setActive(null)
    else if (where === 'recent' && on) setActive(`pinned:${model}`)
    else if (where === 'pinned' && !on) setActive(recent.includes(model) ? `recent:${model}` : null)
  }

  /**
   * Pressing a model: past a few pixels it's a drag. A copy of the row lifts and follows
   * the pointer, the field to drop it on opens at the top of the list, and the row stays
   * behind, faint. Let go over the field and it's pinned (or unpinned); anywhere else and
   * the copy slides back to the row.
   */
  const press = (e: ReactPointerEvent<HTMLDivElement>, entry: Entry, where: Where) => {
    if (e.button !== 0 || (e.target as Element).closest('.yl-mp__pin')) return
    dragged.current = false
    const row = e.currentTarget
    const key = row.dataset['row']!
    const startX = e.clientX
    const startY = e.clientY
    const pointer = e.pointerId
    let moving = false
    const overField = (x: number, y: number) => {
      const field = dropField.current?.getBoundingClientRect()
      return (
        !!field &&
        field.height > 0 &&
        x > field.left - 16 &&
        x < field.right + 16 &&
        y > field.top - 24 &&
        y < field.bottom + 12
      )
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return
      if (!moving) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_START) return
        moving = true
        dragging.current = true
        dragged.current = true
        const box = row.getBoundingClientRect()
        grab.current = { dx: startX - box.left, dy: startY - box.top, w: box.width, x: 0, y: 0 }
        setActive(null)
      }
      grab.current.x = ev.clientX
      grab.current.y = ev.clientY
      const copy = ghost.current
      if (copy) {
        const x = Math.round(ev.clientX - grab.current.dx)
        const y = Math.round(ev.clientY - grab.current.dy)
        copy.style.transform = `translate(${x}px, ${y}px)`
      }
      const over = overField(ev.clientX, ev.clientY)
      const next: Drag = { entry, where, key, over }
      setDrag((now) => (now && now.over === over ? now : next))
      setLastDrag((now) => (now && now.over === over && now.key === key ? now : next))
    }
    const end = (ev: PointerEvent, cancelled: boolean) => {
      if (ev.pointerId !== pointer) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      if (!moving) return
      dragging.current = false
      const copy = ghost.current
      if (!cancelled && overField(ev.clientX, ev.clientY)) {
        togglePin(entry, where, false, copy?.getBoundingClientRect())
        setDrag(null)
        return
      }
      // Back to its row, then gone.
      const home = sheet.current?.querySelector(`[data-row="${key}"]`)?.getBoundingClientRect()
      if (!copy || !home || reducedMotion()) {
        setDrag(null)
        return
      }
      copy
        .animate(
          [
            { transform: copy.style.transform },
            { transform: `translate(${Math.round(home.left)}px, ${Math.round(home.top)}px)` },
          ],
          { duration: 240, easing: EASE, fill: 'forwards' },
        )
        .finished.then(
          () => setDrag(null),
          () => setDrag(null),
        )
    }
    const up = (ev: PointerEvent) => end(ev, false)
    const cancel = (ev: PointerEvent) => end(ev, true)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }

  const toggle = (provider: string, to?: boolean) =>
    setOpened((all) => {
      const next = new Set(all)
      if (to ?? !all.has(provider)) next.add(provider)
      else next.delete(provider)
      return next
    })

  const choose = (model: string, returnFocus: boolean) => {
    setRecent(rememberModel(model))
    onSelect(model)
    onClose(returnFocus)
  }

  const pick = (row: Row, returnFocus: boolean) => {
    if (row.kind === 'model') choose(row.entry.id, returnFocus)
    else if (row.kind === 'provider') toggle(row.provider.id)
    else if (row.kind === 'fast') toggleFast()
    else onClose(returnFocus)
  }

  /** The pointer on a row lights it, unless a model's being dragged over it. */
  const hover = (key: string) => {
    if (!dragging.current) setActive(key)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const keys = rows.map((row) => row.key)
    const at = active === null ? -1 : keys.indexOf(active)
    const row = at < 0 ? null : rows[at]!
    const go = (index: number) => {
      byKeys.current = true
      setActive(keys[(index + keys.length) % keys.length] ?? null)
    }
    let handled = true
    if (e.key === 'ArrowDown') go(at < 0 ? 0 : at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? keys.length - 1 : at - 1)
    else if (e.key === 'ArrowRight' && row?.kind === 'provider' && !opened.has(row.provider.id)) {
      toggle(row.provider.id, true)
    } else if (e.key === 'ArrowLeft' && row?.kind === 'provider' && opened.has(row.provider.id)) {
      toggle(row.provider.id, false)
    } else if (e.key === 'ArrowLeft' && row?.kind === 'model' && row.where === 'list') {
      byKeys.current = true
      setActive(`provider:${row.entry.provider.id}`)
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p' && row?.kind === 'model') {
      togglePin(row.entry, row.where, true)
    } else if (e.key === 'Enter' && row) pick(row, true)
    else if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        setActive(null)
      } else onClose(true)
    } else if (e.key === 'Tab') onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (!shown || !host) return null

  /** A model's row: its provider's logo and, quieter at the end, its name (not under its
      own provider, where it hangs from the provider's logo instead), its own name, a pin
      (shown under the pointer or the keys, or always once pinned), and a check on the
      model in use, each in a column of its own. It can be dragged, to pin it. */
  const modelRow = (entry: Entry, where: Where) => {
    const key = modelKey(entry, where)
    const isPinned = pinned.includes(entry.id)
    return (
      <div
        key={key}
        id={`${id}-${key}`}
        data-row={key}
        data-flip={key}
        data-lit={active === key ? '' : undefined}
        data-dragged={drag?.key === key ? '' : undefined}
        className={where === 'list' ? 'yl-dd__item yl-dd__item--sub yl-mp__leaf' : 'yl-dd__item'}
        role="option"
        aria-selected={entry.id === value}
        onPointerEnter={() => hover(key)}
        onPointerDown={(e) => press(e, entry, where)}
        onClick={() => {
          // The end of a drag isn't a pick.
          if (dragged.current) dragged.current = false
          else choose(entry.id, false)
        }}
      >
        {where !== 'list' && (
          <span className="yl-dd__icon">
            <ProviderLogo src={entry.provider.logo} />
          </span>
        )}
        <span className="yl-dd__label">
          <Marked text={entry.name} query={where === 'found' ? query : ''} />
        </span>
        {where !== 'list' && <span className="yl-dd__end">{entry.provider.name}</span>}
        <span
          className="yl-mp__pin"
          role="button"
          aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${entry.name}`}
          aria-pressed={isPinned}
          onClick={(e) => {
            e.stopPropagation()
            togglePin(entry, where, false)
          }}
        >
          <PinIcon />
        </span>
        <span className="yl-mp__check">{entry.id === value && <CheckIcon />}</span>
      </div>
    )
  }

  const heading = (key: string, text: string) => (
    <div
      key={`heading:${key}`}
      data-flip={`heading:${key}`}
      className="yl-dd__heading"
      role="presentation"
    >
      {text}
    </div>
  )

  const info = card?.entry
  const unpinning = !!lastDrag && pinned.includes(lastDrag.entry.id)
  const overField = !!drag?.over
  return createPortal(
    <>
      <div
        ref={sheet}
        className="yl-dd yl-mp nd-menu"
        role="dialog"
        aria-label="Model"
        data-closing={closing ? '' : undefined}
        data-side={place?.side}
        data-dragging={drag ? '' : undefined}
        style={
          place
            ? { left: place.left, top: place.top, bottom: place.bottom, width: WIDTH }
            : { left: 0, top: 0, width: WIDTH, visibility: 'hidden' }
        }
        // Pressing a row doesn't take focus from the search, so the keys keep working.
        onMouseDown={(e) => {
          if (e.target !== input.current) e.preventDefault()
        }}
        onPointerLeave={() => setActive(null)}
      >
        <div className="yl-dd__card">
          <label className="yl-mp__search">
            <span className="yl-dd__icon">
              <SearchIcon />
            </span>
            <input
              ref={input}
              className="yl-mp__input"
              role="combobox"
              aria-expanded
              aria-controls={`${id}-list`}
              aria-autocomplete="list"
              aria-activedescendant={active === null ? undefined : `${id}-${active}`}
              placeholder="Search models"
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(e) => {
                const next = e.target.value
                setQuery(next)
                const first = next.trim() ? find(next, models)[0] : undefined
                setActive(first ? modelKey(first, 'found') : null)
              }}
              onKeyDown={onKeyDown}
            />
          </label>
          {/* Where a dragged model is dropped to pin it: it opens while one's dragged. */}
          <div className="yl-acc" data-open={drag ? '' : undefined} inert>
            <div className="yl-acc__inner">
              <div ref={dropField} className="yl-mp__drop" data-over={overField ? '' : undefined}>
                <PinIcon pinned={overField !== unpinning} />
                {/* Both lines in one place, crossing over as a model comes over the field. */}
                <span className="yl-mp__says">
                  <span data-shown={!overField || undefined}>
                    {unpinning ? 'Drop here to unpin' : 'Drop here to pin'}
                  </span>
                  <span data-shown={overField || undefined}>
                    {unpinning ? 'Release to unpin' : 'Release to pin'}
                  </span>
                </span>
              </div>
            </div>
          </div>
          <div ref={view} className="yl-mp__view" style={{ maxHeight: place?.cap }}>
            {/* Searching and browsing are two lists, swapped at once. */}
            <div
              key={searching ? 'found' : 'all'}
              id={`${id}-list`}
              className="yl-mp__list"
              role="listbox"
              aria-label="Models"
            >
              <span ref={listLight} className="yl-dd__hl" aria-hidden />
              {searching ? (
                found.length > 0 ? (
                  found.map((entry) => modelRow(entry, 'found'))
                ) : (
                  <div className="yl-mp__empty">No models match “{query.trim()}”</div>
                )
              ) : (
                <>
                  {pinnedEntries.length > 0 && heading('pinned', 'Pinned')}
                  {pinnedEntries.map((entry) => modelRow(entry, 'pinned'))}
                  {recentEntries.length > 0 && heading('recent', 'Recent')}
                  {recentEntries.map((entry) => modelRow(entry, 'recent'))}
                  {providers.length > 0 ? (
                    heading('providers', 'Providers')
                  ) : (
                    <div className="yl-mp__empty">Sign in to an agent to use its models</div>
                  )}
                  {providers.map((provider) => {
                    const isOpen = opened.has(provider.id)
                    const key = `provider:${provider.id}`
                    return (
                      <Fragment key={provider.id}>
                        <div
                          id={`${id}-${key}`}
                          data-row={key}
                          data-flip={key}
                          className="yl-dd__item yl-mp__provider"
                          role="option"
                          aria-selected={false}
                          aria-expanded={isOpen}
                          onPointerEnter={() => hover(key)}
                          onClick={() => toggle(provider.id)}
                        >
                          <span className="yl-dd__icon">
                            <ProviderLogo src={provider.logo} />
                          </span>
                          <span className="yl-dd__label">
                            {provider.name}
                            {provider.models.some((model) => model.id === value) && (
                              <span className="yl-mp__dot" title="The model in use is here" />
                            )}
                          </span>
                          <ChevronIcon className="yl-dd__chevron" />
                        </div>
                        {/* Its models, opening under it. */}
                        <div className="yl-acc" data-open={isOpen ? '' : undefined} inert={!isOpen}>
                          <div className="yl-acc__inner">
                            {provider.models.map((model) =>
                              modelRow({ ...model, provider }, 'list'),
                            )}
                          </div>
                        </div>
                      </Fragment>
                    )
                  })}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="yl-dd__tray">
          <span ref={trayLight} className="yl-dd__hl" aria-hidden />
          <FastRow value={value} onEnter={() => hover('fast')} />
          <div
            id={`${id}-connect`}
            data-row="connect"
            className="yl-dd__item"
            role="button"
            onPointerEnter={() => hover('connect')}
            onClick={() => {
              onClose(false)
              askSettings('agents')
            }}
          >
            <span className="yl-dd__icon">
              <PlusIcon />
            </span>
            <span className="yl-dd__label">Connect a provider</span>
          </div>
        </div>
      </div>

      {/* The model being dragged: a lifted copy of its row, under the pointer. */}
      {drag && (
        <div
          ref={ghost}
          className="yl-mp__ghost"
          data-over={drag.over ? '' : undefined}
          style={{
            width: grab.current.w,
            transform: `translate(${Math.round(grab.current.x - grab.current.dx)}px, ${Math.round(grab.current.y - grab.current.dy)}px)`,
          }}
          aria-hidden
        >
          <span className="yl-dd__icon">
            <ProviderLogo src={drag.entry.provider.logo} />
          </span>
          <span className="yl-dd__label">{drag.entry.name}</span>
          <span className="yl-dd__end">{drag.entry.provider.name}</span>
        </div>
      )}

      {/* The info card on the model you're on. The outer box holds its place and glides;
          the inner one is the card, growing in and out. */}
      <div
        ref={cardEl}
        className="yl-mpi"
        data-shown={cardShown && !closing && !drag ? '' : undefined}
        style={{ width: CARD_W }}
        aria-hidden
      >
        <div className="yl-mpi__in">
          {/* The model's details on a white card, which change as you move between
              models; the keys under it on the tray. */}
          {/* Moving between models, only what changes moves: the name, the provider and
              the context roll in the way you moved (SwapText), the logo cross-fades when
              the provider changes, and the bars fill or empty one by one. */}
          <div className="yl-mpi__card">
            {info && card && (
              <div key={cardRun} className="yl-mpi__body">
                <div className="yl-mpi__head">
                  <CardLogo provider={info.provider} />
                  <div className="yl-mpi__title">
                    <div className="yl-mpi__name">
                      <SwapText text={info.name} dir={card.dir} />
                    </div>
                    <div className="yl-mpi__provider">
                      <SwapText text={info.provider.name} dir={card.dir} />
                    </div>
                  </div>
                </div>
                {/* Only what the agent reports about the model. */}
                {(info.smarts !== undefined ||
                  info.speed !== undefined ||
                  info.context !== undefined) && (
                  <dl className="yl-mpi__facts">
                    {info.smarts !== undefined && (
                      <>
                        <dt>Intelligence</dt>
                        <dd>
                          <Meter value={info.smarts} />
                        </dd>
                      </>
                    )}
                    {info.speed !== undefined && (
                      <>
                        <dt>Speed</dt>
                        <dd>
                          <Meter value={info.speed} />
                        </dd>
                      </>
                    )}
                    {info.context !== undefined && (
                      <>
                        <dt>Context</dt>
                        <dd>
                          <SwapText text={info.context} dir={card.dir} />
                        </dd>
                      </>
                    )}
                  </dl>
                )}
              </div>
            )}
          </div>
          <div className="yl-mpi__keys">
            <kbd className="yl-dd__key">↵</kbd>
            Use
            <kbd className="yl-dd__key">{MAC ? '⌘P' : 'Ctrl P'}</kbd>
            {info && pinned.includes(info.id) ? 'Unpin' : 'Pin'}
          </div>
        </div>
      </div>
    </>,
    host,
  )
}
