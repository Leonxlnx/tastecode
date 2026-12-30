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
  modelEntries,
  pinModel,
  rememberModel,
  savedRecent,
  usable,
  type Entry,
  type Provider,
} from './models'
import { reducedMotion } from './pages/motion'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { ProviderLogo } from './ProviderLogo'
import { ClockIcon } from './settings/RowIcons'
import { light } from './menu'
import { useShortcutCloses } from './menuKeys'
import { atRest, glideHeight, heightOf } from './glide'
import { CHECK_END, EDGE_RIGHT } from './menuPlace'
import { askSettings } from './settingsAsk'
import { BARS } from './features/agentset/about'
import { useTint, wornBy } from './features/agentset/tint'
import './styles/features/models.css'

const EXIT_MS = 100
const WIDTH = 296
const LABEL_IN = 4 + 10 + 16 + 9
const ANCHOR_TEXT_IN = 10
const GAP = 6
const EDGE = 8
const LIST_MIN = 168
const EASE = 'cubic-bezier(0.25, 1, 0.5, 1)'
const RESIZE = { duration: 220, easing: EASE }
const SHIFT = { duration: 340, easing: EASE }
const ARRIVE = { duration: 220, easing: 'ease-out' }
const LEAVE = { duration: 200, easing: 'ease-in', fill: 'forwards' } as const
const CARD_W = 244
/** Letters of a name that surely stand on one line of the card, in capitals too. A longer one,
    which the list cuts, is there whole, on as many lines as it takes: what swaps letter by letter
    can't wrap. */
const NAME_LINE = 20
const CARD_GAP = 8
const CARD_DELAY = 120
const CARD_GRACE = 120
const CARD_GLIDE = { duration: 240, easing: EASE }
const DRAG_START = 4
const MAC = navigator.userAgent.includes('Mac')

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
  | { key: string; kind: 'older'; provider: Provider }
  | { key: string; kind: 'connect' }
  | { key: string; kind: 'fast' }
  | { key: 'last'; kind: 'last' }

type Drag = { entry: Entry; where: Where; key: string; over: boolean; w: number }

const modelKey = (entry: Entry, where: Where) => `${where === 'list' ? 'model' : where}:${entry.id}`

/** A provider's models that show when it opens: the current generation of each family, and
    the model in use whatever its age. */
const currentOf = (provider: Provider, value: string) =>
  provider.models.filter((model) => !model.older || model.id === value)

/** The ones folded under its "Older models" row. */
const olderOf = (provider: Provider, value: string) =>
  provider.models.filter((model) => model.older && model.id !== value)

const listRow = (model: Provider['models'][number], provider: Provider): Row => ({
  key: `model:${model.id}`,
  kind: 'model',
  entry: { ...model, provider },
  where: 'list',
})

function find(query: string, models: Entry[]): Entry[] {
  const q = query.trim().toLowerCase()
  const words = q.split(/\s+/)
  const rank = (entry: Entry) => {
    const name = entry.name.toLowerCase()
    if (name.split(/[\s-]+/).some((word) => word.startsWith(q))) return 0
    if (name.includes(q)) return 1
    // The provider's name, also together with the model's: "claude opus".
    const all = `${entry.provider.name} ${name}`.toLowerCase()
    if (words.every((word) => all.includes(word))) return 2
    return -1
  }
  return models
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((found) => found.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((found) => found.entry)
}

type Before = Map<string, { box: DOMRect; copy?: HTMLElement }>

function before(from: Before, key: string) {
  if (from.has(key)) return { key, box: from.get(key)!.box }
  const split = key.indexOf(':')
  const kind = key.slice(0, split)
  const model = key.slice(split + 1)
  if (kind === 'provider' || kind === 'heading' || kind === 'older') return undefined
  for (const where of ['pinned', 'recent', 'model', 'found']) {
    const there = from.get(`${where}:${model}`)
    if (there) return { key: `${where}:${model}`, box: there.box }
  }
  return undefined
}

function Meter({ value }: { value: number }) {
  return (
    <span className="yl-mpi__meter">
      {Array.from({ length: BARS }, (_, step) => {
        const on = step < value
        const delay = (on ? step : BARS - 1 - step) * 34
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

/** What is known about a model. The rows are the same ones from model to model, so nothing moves
    but the bars and the letters; the box stays there also with none (its height glides to it). */
function Facts({ of, dir }: { of: Entry; dir: 1 | -1 }) {
  return (
    <div className="f-about">
      {!!of.facts?.length && (
        <dl className="yl-mpi__facts">
          {of.facts.map((fact) => (
            <Fragment key={fact.id}>
              <dt>{fact.label}</dt>
              <dd>
                {'bars' in fact ? (
                  <Meter value={fact.bars} />
                ) : (
                  <SwapText text={fact.value} dir={dir} />
                )}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </div>
  )
}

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
  tiers = false,
  last,
  toEnd = false,
  onSelect,
  onClose,
}: {
  open: boolean
  fromKeys: boolean
  anchor: RefObject<HTMLElement | null>
  value: string
  /** What it picks for sends the tier with its messages: only then is there a Fast switch. */
  tiers?: boolean
  /** Where no model of its own is a choice too (Settings, New chats): a first row, "Last used". */
  last?: { on: boolean; onPick: () => void }
  /** Its checks stand under its button's arrow, as a ChoiceMenu's at the end of a row do. */
  toEnd?: boolean
  onSelect: (id: string) => void
  /** As a ChoiceMenu's. */
  onClose: (returnFocus: boolean, picked?: boolean) => void
}) {
  const id = useId()
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [olderOpened, setOlderOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [active, setActive] = useState<string | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [card, setCard] = useState<{ entry: Entry; key: string; dir: 1 | -1 } | null>(null)
  const [cardRun, setCardRun] = useState(0)
  const [cardShown, setCardShown] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const listLight = useRef<HTMLSpanElement>(null)
  const trayLight = useRef<HTMLSpanElement>(null)
  const viewHeight = useRef(0)
  const byKeys = useRef(false)
  const cardEl = useRef<HTMLDivElement>(null)
  const cardTimer = useRef<number | undefined>(undefined)
  const cardPlaced = useRef(false)
  const cardGlide = useRef<Animation | null>(null)
  const aboutHeight = useRef(0)
  const chosen = useTint()
  const tintOf = (key: string | undefined) => wornBy(key, chosen)
  const flipFrom = useRef<Before | null>(null)
  const popPin = useRef<string | null>(null)
  const dragging = useRef(false)
  const dragged = useRef(false)
  const grab = useRef({ dx: 0, dy: 0, w: 0, x: 0, y: 0 })
  const ghost = useRef<HTMLDivElement>(null)
  const dropField = useRef<HTMLDivElement>(null)
  const [lastDrag, setLastDrag] = useState<Drag | null>(null)

  // Only the models of the agents you're signed in to (models.ts: usable); before the first
  // full roster is in, those already known to be ready, filling in as they answer.
  const { agents, known, complete } = useAgents()
  const providers = usable(agents, known, complete)
  const models = modelEntries(providers)
  const searching = query.trim() !== ''
  const found = searching ? find(query, models) : []
  const entriesOf = (ids: string[]) =>
    ids.flatMap((mid) => models.filter((model) => model.id === mid))
  const pinnedEntries = entriesOf(pinned)
  const recentEntries = entriesOf(recent.filter((mid) => !pinned.includes(mid)))

  const rows: Row[] = searching
    ? found.map((entry): Row => ({
        key: modelKey(entry, 'found'),
        kind: 'model',
        entry,
        where: 'found',
      }))
    : [
        ...(last ? [{ key: 'last', kind: 'last' } as const] : []),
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
            ? [
                ...currentOf(provider, value).map((model): Row => listRow(model, provider)),
                ...(olderOf(provider, value).length > 0
                  ? [{ key: `older:${provider.id}`, kind: 'older' as const, provider }]
                  : []),
                ...(olderOpened.has(provider.id)
                  ? olderOf(provider, value).map((model): Row => listRow(model, provider))
                  : []),
              ]
            : []),
        ]),
      ]
  if (tiers && fastTierOf(value)) rows.push({ key: 'fast', kind: 'fast' })
  rows.push({ key: 'connect', kind: 'connect' })

  useEffect(() => {
    if (open) {
      const inUse = models.find((model) => model.id === value)
      const remembered = savedRecent()
      const pins = loadPinned()
      setShown(true)
      setClosing(false)
      setPlace(null)
      setQuery('')
      setRecent(remembered)
      setPinned(pins)
      // Nothing pinned or used before to pick from at once: the models of the agent in use (or
      // of the only one there is) are, without opening it first.
      const quick = models.some((model) => pins.includes(model.id) || remembered.includes(model.id))
      const own = inUse?.provider ?? (providers.length === 1 ? providers[0] : undefined)
      setOpened(new Set(quick || !own ? [] : [own.id]))
      setOlderOpened(new Set())
      setDrag(null)
      setActive(
        !fromKeys || !inUse
          ? fromKeys && last?.on
            ? 'last'
            : null
          : pins.includes(inUse.id)
            ? `pinned:${inUse.id}`
            : remembered.includes(inUse.id)
              ? `recent:${inUse.id}`
              : quick
                ? `provider:${inUse.provider.id}`
                : `model:${inUse.id}`,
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

  useLayoutEffect(() => {
    if (shown) setHost(anchor.current?.closest<HTMLElement>('.nd') ?? null)
  }, [shown, anchor])

  useLayoutEffect(() => {
    if (!shown || !host || place) return
    const at = anchor.current?.getBoundingClientRect()
    const box = sheet.current
    const list = view.current
    if (!at || !box || !list) return
    const left = Math.round(
      Math.min(
        Math.max(toEnd ? at.right - WIDTH + CHECK_END : at.left + ANCHOR_TEXT_IN - LABEL_IN, EDGE),
        innerWidth - WIDTH - EDGE_RIGHT,
      ),
    )
    const height = heightOf(box)
    // Everything but the list: the search, the tray.
    const frame = height - heightOf(list)
    const below = Math.round(at.bottom + GAP)
    const roomBelow = innerHeight - EDGE - below
    const roomAbove = at.top - GAP - EDGE
    const bottom = Math.round(innerHeight - at.top + GAP)
    // Always a cap from the room on its side: the list can grow after it is placed (Older models
    // opened, a search cleared) and then scrolls inside itself instead of running off the window.
    if (height <= roomBelow || roomBelow - frame >= LIST_MIN) {
      setPlace({ left, top: below, side: 'below', cap: Math.floor(roomBelow - frame) })
    } else if (height <= roomAbove || roomAbove - frame >= LIST_MIN) {
      setPlace({ left, bottom, side: 'above', cap: Math.floor(roomAbove - frame) })
    } else {
      const top = Math.max(EDGE, Math.min(below, innerHeight - EDGE - height))
      setPlace({
        left,
        top: Math.round(top),
        side: 'below',
        cap: Math.floor(innerHeight - EDGE - top - frame),
      })
    }
  })

  useEffect(() => {
    if (open && place) input.current?.focus({ preventScroll: true })
  }, [open, place])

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
  useShortcutCloses(open, sheet, anchor, () => onClose(false))

  useEffect(() => {
    const box = view.current
    if (!box) return
    const watch = new ResizeObserver(() => {
      viewHeight.current = heightOf(box)
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [shown, host])

  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    if (!searching) box.style.minHeight = ''
    else if (place?.side === 'above' && !box.style.minHeight)
      box.style.minHeight = `${viewHeight.current}px`
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [query, pinned.join()])

  useLayoutEffect(() => {
    const row = active && sheet.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)
    light(listLight.current, row && row.closest('.yl-mp__list') ? row : null)
    light(trayLight.current, row && row.closest('.yl-dd__tray') ? row : null)
    if (row && byKeys.current) row.scrollIntoView({ block: 'nearest' })
    byKeys.current = false
  })

  useLayoutEffect(() => {
    const from = flipFrom.current
    const pop = popPin.current
    flipFrom.current = null
    popPin.current = null
    const list = sheet.current?.querySelector('.yl-mp__list')
    if (!from || !list || reducedMotion()) return
    let litShift = 0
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
    for (const gone of from) {
      const [key, { box, copy }] = gone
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
      list.querySelector(`[data-row="${pop}"] .yl-pin`)?.animate([{ scale: 0.7 }, { scale: 1 }], {
        duration: 200,
        easing: 'cubic-bezier(0.25, 1, 0.5, 1)',
      })
    }
  })

  const lit = rows.find((row) => row.key === active)
  const litModel = lit?.kind === 'model' ? lit : null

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

  useLayoutEffect(() => {
    const box = cardEl.current
    if (!box || !cardShown || !card) {
      if (!cardShown) {
        cardPlaced.current = false
        aboutHeight.current = 0
      }
      return
    }
    const row = sheet.current?.querySelector<HTMLElement>(`[data-row="${card.key}"]`)
    if (!row || !sheet.current) return
    const edge = atRest(sheet.current)
    // The card stays over the chat's own column (the card the box sits in), never over a side
    // panel beside it: with no room on either side of the menu there, it is left out (the menu
    // names the model; the card only adds its facts and keys).
    const column = anchor.current?.closest('.nd-main')?.getBoundingClientRect()
    const lo = column ? column.left : 0
    const hi = column ? column.right : innerWidth
    const right = edge.right + CARD_GAP + CARD_W <= hi - EDGE
    const roomLeft = edge.left - CARD_GAP - CARD_W >= lo + EDGE
    box.toggleAttribute('data-no-room', !right && !roomLeft)
    const left = right ? edge.right + CARD_GAP : edge.left - CARD_GAP - CARD_W
    const sliding = getComputedStyle(row).translate.split(' ')[1]
    const rests = atRest(sheet.current, row).top - (sliding ? parseFloat(sliding) : 0)
    // What is said about a model is longer or shorter than about the last one: the card goes
    // along, and is placed by the height it will rest at.
    const about = box.querySelector<HTMLElement>('.f-about')
    if (about) aboutHeight.current = glideHeight(about, aboutHeight.current, CARD_GLIDE)
    const drawn = about ? heightOf(about) : 0
    const height = box.getBoundingClientRect().height - drawn + (about ? aboutHeight.current : 0)
    const top = Math.min(Math.max(rests - 12, EDGE), innerHeight - EDGE - height)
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

  const flip = (drop?: { model: string; at: DOMRect }) => {
    const list = sheet.current?.querySelector('.yl-mp__list')
    if (!list) return
    const from: Before = new Map()
    for (const item of list.querySelectorAll<HTMLElement>('[data-flip]')) {
      const box = item.getBoundingClientRect()
      if (!box.height) continue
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
      const next: Drag = { entry, where, key, over, w: grab.current.w }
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

  const toggleOlder = (provider: string) =>
    setOlderOpened((all) => {
      const next = new Set(all)
      if (all.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })

  const choose = (model: string, returnFocus: boolean) => {
    setRecent(rememberModel(model))
    onSelect(model)
    onClose(returnFocus, true)
  }

  const pick = (row: Row, returnFocus: boolean) => {
    if (row.kind === 'model') choose(row.entry.id, returnFocus)
    else if (row.kind === 'provider') toggle(row.provider.id)
    else if (row.kind === 'older') toggleOlder(row.provider.id)
    else if (row.kind === 'fast') toggleFast()
    else if (row.kind === 'last') {
      last?.onPick()
      onClose(returnFocus, true)
    } else {
      // Settings takes the focus, so the box doesn't get it back.
      onClose(false)
      askSettings('agents')
    }
  }

  const hover = (key: string) => {
    if (!dragging.current) setActive(key)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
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
    } else if (
      e.key === 'ArrowRight' &&
      row?.kind === 'older' &&
      !olderOpened.has(row.provider.id)
    ) {
      toggleOlder(row.provider.id)
    } else if (
      e.key === 'ArrowLeft' &&
      ((row?.kind === 'model' && row.where === 'list') || row?.kind === 'older')
    ) {
      byKeys.current = true
      setActive(`provider:${row.kind === 'older' ? row.provider.id : row.entry.provider.id}`)
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p' && row?.kind === 'model') {
      togglePin(row.entry, row.where, true)
    } else if (e.key === 'Enter' && row) pick(row, true)
    else if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        setActive(null)
      } else onClose(true)
    } else if (e.key === 'Tab' && !e.ctrlKey) onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (!shown || !host) return null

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
        data-tint={tintOf(entry.id)}
        onPointerEnter={() => hover(key)}
        onPointerDown={(e) => press(e, entry, where)}
        onClick={() => {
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

  // Inside an open provider: the row that folds its older generations, and those models.
  const olderRow = (provider: Provider) => {
    const rest = olderOf(provider, value)
    if (rest.length === 0) return null
    const key = `older:${provider.id}`
    const isOpen = olderOpened.has(provider.id)
    return (
      <>
        <div
          id={`${id}-${key}`}
          data-row={key}
          data-flip={key}
          data-lit={active === key ? '' : undefined}
          className="yl-dd__item yl-dd__item--sub yl-mp__leaf yl-mp__older"
          role="option"
          aria-selected={false}
          aria-expanded={isOpen}
          onPointerEnter={() => hover(key)}
          onClick={() => toggleOlder(provider.id)}
        >
          <span className="yl-dd__label">Older models</span>
          <span className="yl-dd__end">{rest.length}</span>
          <ChevronIcon className="yl-dd__chevron" />
        </div>
        <div className="yl-acc" data-open={isOpen ? '' : undefined} inert={!isOpen}>
          <div className="yl-acc__inner">
            {rest.map((model) => modelRow({ ...model, provider }, 'list'))}
          </div>
        </div>
      </>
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
        data-tint={tintOf(value)}
        data-closing={closing ? '' : undefined}
        data-side={place?.side}
        data-dragging={drag ? '' : undefined}
        style={
          place
            ? { left: place.left, top: place.top, bottom: place.bottom, width: WIDTH }
            : { left: 0, top: 0, width: WIDTH, visibility: 'hidden' }
        }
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
          <div className="yl-acc" data-open={drag ? '' : undefined} inert>
            <div className="yl-acc__inner">
              <div ref={dropField} className="yl-mp__drop" data-over={overField ? '' : undefined}>
                <PinIcon pinned={overField !== unpinning} />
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
          <div
            ref={view}
            className="yl-mp__view"
            style={{
              maxHeight: place?.cap === undefined ? undefined : `min(336px, ${place.cap}px)`,
            }}
          >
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
                  {last && (
                    <div
                      id={`${id}-last`}
                      data-row="last"
                      data-flip="last"
                      data-lit={active === 'last' ? '' : undefined}
                      className="yl-dd__item"
                      role="option"
                      aria-selected={last.on}
                      onPointerEnter={() => hover('last')}
                      onClick={() => pick({ key: 'last', kind: 'last' }, false)}
                    >
                      <span className="yl-dd__icon">
                        <ClockIcon />
                      </span>
                      <span className="yl-dd__label">Last used</span>
                      <span className="yl-mp__check">{last.on && <CheckIcon />}</span>
                    </div>
                  )}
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
                              <span
                                className="yl-mp__dot"
                                data-tint={tintOf(value)}
                                title="The model in use is here"
                              />
                            )}
                          </span>
                          <ChevronIcon className="yl-dd__chevron" />
                        </div>
                        <div className="yl-acc" data-open={isOpen ? '' : undefined} inert={!isOpen}>
                          <div className="yl-acc__inner">
                            {currentOf(provider, value).map((model) =>
                              modelRow({ ...model, provider }, 'list'),
                            )}
                            {olderRow(provider)}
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
          {tiers && <FastRow value={value} onEnter={() => hover('fast')} />}
          <div
            id={`${id}-connect`}
            data-row="connect"
            className="yl-dd__item"
            role="button"
            onPointerEnter={() => hover('connect')}
            onClick={() => pick({ key: 'connect', kind: 'connect' }, false)}
          >
            <span className="yl-dd__icon">
              <PlusIcon />
            </span>
            <span className="yl-dd__label">Connect a provider</span>
          </div>
        </div>
      </div>

      {drag && (
        <div
          ref={(el) => {
            ghost.current = el
            if (el)
              el.style.transform = `translate(${Math.round(grab.current.x - grab.current.dx)}px, ${Math.round(grab.current.y - grab.current.dy)}px)`
          }}
          className="yl-mp__ghost"
          data-over={drag.over ? '' : undefined}
          style={{ width: drag.w }}
          aria-hidden
        >
          <span className="yl-dd__icon">
            <ProviderLogo src={drag.entry.provider.logo} />
          </span>
          <span className="yl-dd__label">{drag.entry.name}</span>
          <span className="yl-dd__end">{drag.entry.provider.name}</span>
        </div>
      )}

      <div
        ref={cardEl}
        className="yl-mpi"
        data-shown={cardShown && !closing && !drag ? '' : undefined}
        style={{ width: CARD_W }}
        aria-hidden
      >
        <div className="yl-mpi__in">
          <div className="yl-mpi__card">
            {info && card && (
              <div key={cardRun} className="yl-mpi__body" data-tint={tintOf(info.id)}>
                <div className="yl-mpi__head">
                  <CardLogo provider={info.provider} />
                  <div className="yl-mpi__title">
                    <div className="yl-mpi__name">
                      {info.name.length > NAME_LINE ? (
                        <span className="yl-mpi__whole">{info.name}</span>
                      ) : (
                        <SwapText text={info.name} dir={card.dir} />
                      )}
                    </div>
                    <div className="yl-mpi__provider">
                      <SwapText text={info.provider.name} dir={card.dir} />
                    </div>
                  </div>
                </div>
                <Facts of={info} dir={card.dir} />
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
