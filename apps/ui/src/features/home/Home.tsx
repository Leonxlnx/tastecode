/**
 * New chat: the chat box low on the left and, around it, the chats that matter now, each on a band
 * that runs under its title, turns past the box and goes down beside it. The words are real
 * buttons; the light in the bands is drawn (paint.ts). Quiet (Settings › Appearance) is the same
 * figure turned down: a list over the box and a thin arc of light for each chat. Behind either a
 * wallpaper may lead, the theme's or the person's (ground.ts).
 *
 * The box is the page's own chat box, not a part of this: this measures it and says where it stands
 * (`--home-gap`, `--home-box` on the page; styles/features/home.css).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { renameChat } from '../../chat/store'
import { reducedMotion } from '../../pages/motion'
import { openNewProject } from '../../projectDialog'
import { NO_FOLDER } from '../../places'
import { askSettings } from '../../settingsAsk'
import { openFolder, useWorkspace } from '../../workspace'
import { useBackdropAwake } from '../backdrop/awake'
import { HomeBackdrop } from '../backdrop/home'
import { askChatMenu } from '../sidebar/menuAsk'
import { backToBox, boxLeaves, boxOn } from './bar'
import { Bands } from './Bands'
import { useHomeColours } from './colours'
import { rememberCount, rememberedCount, useHomeLook } from './config'
import { useHomeEntries, type HomeEntry } from './data'
import { carryOff, flyTitle, homeLeaves } from './flight'
import { useHomeGround } from './ground'
import { homeLayout, MOST, QUIET_MOST, quietLayout, roomFor } from './layout'
import { cellOf, stepOf } from './palette'
import { pointAt } from './point'
import { Quiet } from './QuietList'
import { keepBand, showBands } from './slot'
import { forgetWidths, HOME_WORDS, onTitleFont, titleFont, type StartId } from './words'
import '../../styles/features/home.css'

/** New chat has shown in this window: it arrives once, later visits find it there. */
let arrived = false

/** The chat box's field at rest (`.yl-chat__field`, styles/desktop.css), if it cannot be read. */
const FIELD = 66

interface Place {
  width: number
  height: number
  /** The chat box's height at rest: empty, its controls on one line. */
  rest: number
  /** How much higher the box is now than at rest, and how far its notes reach over it. */
  grown: number
  over: number
  /** Device pixels per CSS pixel, the interface's own zoom included. */
  scale: number
  /** The titles' font, which they are measured in. */
  family: string
}

/** How much higher the box's row of controls is than one line of them. */
function linesOver(box: HTMLElement): number {
  const row = box.querySelector<HTMLElement>('.yl-chat__row')
  if (!row) return 0
  const items = [...row.children].filter((one): one is HTMLElement => one instanceof HTMLElement)
  const line = Math.max(0, ...items.map((one) => one.offsetHeight))
  const { paddingTop, paddingBottom } = getComputedStyle(row)
  const least = line + (parseFloat(paddingTop) || 0) + (parseFloat(paddingBottom) || 0)
  return line ? Math.max(0, row.offsetHeight - least) : 0
}

function measure(section: HTMLElement): Place | null {
  const page = section.parentElement
  const box = boxOn(page)
  if (!page || !box || page.clientWidth === 0) return null
  const field = box.querySelector<HTMLElement>('.yl-chat__field')
  const least = (field && parseFloat(getComputedStyle(field).minHeight)) || FIELD
  // A narrow box has its controls on two lines. That is growth too, never its size at rest: the
  // box's width is made from that size, and the two would chase each other for ever.
  const grown = (field ? Math.max(0, field.offsetHeight - least) : 0) + linesOver(box)
  let over = 0
  for (const note of box.querySelectorAll<HTMLElement>('.yl-chat__note, .yl-chat__top'))
    over = Math.max(over, -note.offsetTop)
  const style = getComputedStyle(section)
  const zoom = (page as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  return {
    width: page.clientWidth,
    height: page.clientHeight,
    rest: box.offsetHeight - grown,
    grown,
    over,
    scale: (window.devicePixelRatio || 1) * zoom,
    family: style.getPropertyValue('--home-title').trim() || style.fontFamily,
  }
}

const samePlace = (a: Place | null, b: Place | null) =>
  a === b || (!!a && !!b && (Object.keys(a) as (keyof Place)[]).every((key) => a[key] === b[key]))

/** Two sizes of the page within this long are a slide: a side bar opens, a window is pulled. */
const SLIDE_MS = 140

/**
 * The page's and the box's sizes, as they are and as they change while the page is up, and whether
 * its own is changing right now. Out of sight nothing is measured, so nothing is drawn again there;
 * back in sight it is, before it is painted.
 */
function usePlace(section: { current: HTMLElement | null }, on: boolean) {
  const [place, setPlace] = useState<Place | null>(null)
  const [sliding, setSliding] = useState(false)
  useLayoutEffect(() => {
    const el = section.current
    const page = el?.parentElement
    const box = boxOn(page ?? null)
    if (!on || !el || !page || !box) return
    let last = { width: 0, height: 0, at: -Infinity }
    let rests = 0
    const read = () => {
      const next = measure(el)
      if (!next) return
      const { width, height } = next
      if (width !== last.width || height !== last.height) {
        const at = performance.now()
        if (at - last.at < SLIDE_MS) {
          setSliding(true)
          clearTimeout(rests)
          rests = window.setTimeout(() => setSliding(false), SLIDE_MS)
        }
        last = { width, height, at }
      }
      setPlace((was) => (samePlace(was, next) ? was : next))
    }
    read()
    const sizes = new ResizeObserver(read)
    sizes.observe(page)
    sizes.observe(box)
    // A note over the box comes and goes without changing its size.
    const notes = new MutationObserver(read)
    notes.observe(box, { childList: true })
    addEventListener('resize', read)
    return () => {
      sizes.disconnect()
      notes.disconnect()
      removeEventListener('resize', read)
      clearTimeout(rests)
      setSliding(false)
    }
  }, [section, on])
  return { place, sliding }
}

/** The font the titles were last measured in. */
let measuredIn = ''

/**
 * Whether the titles' font is there, so that a title is never seen in another one first, and its
 * name to measure by. A font that comes later than that waits has the name written anew, with a
 * space after it: what was measured by the name is kept for as long as that stays the same.
 */
function useTitleFont(family: string | undefined) {
  const [ready, setReady] = useState(measuredIn)
  const [anew, setAnew] = useState(false)
  useEffect(
    () => (family ? onTitleFont(family, () => setAnew((was) => !was)) : undefined),
    [family],
  )
  useEffect(() => {
    if (!family || family === ready) return
    let gone = false
    void titleFont(family).then(() => {
      measuredIn = family
      forgetWidths()
      if (!gone) setReady(family)
    })
    return () => {
      gone = true
    }
  }, [family, ready])
  return {
    lettered: family !== undefined && ready === family,
    letters: anew ? `${family ?? ''} ` : (family ?? ''),
  }
}

/**
 * False until the window has painted once, if `wait`: the interface's first paint does not wait for
 * the drawing, which fades in then anyway.
 */
function usePainted(wait: boolean) {
  const [painted, setPainted] = useState(!wait)
  useEffect(() => {
    if (painted) return
    const show = () => setPainted(true)
    let after = 0
    const frame = requestAnimationFrame(() => {
      after = window.setTimeout(show)
    })
    // A window nobody sees has no frames.
    const late = window.setTimeout(show, 400)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(after)
      clearTimeout(late)
    }
  }, [painted])
  return painted
}

/** How long after the pointer's last move the chats may change places again. */
const HOLD_MS = 2500

/** Somebody is about to pick a chat: the pointer moved over them just now, or the focus is among
    them. The two are apart: a pointer that comes to rest does not end what the focus holds. */
function useHold(section: { current: HTMLElement | null }, on: boolean) {
  const [pointer, setPointer] = useState(false)
  /** Which of them has the focus, from the nearest one. */
  const [focus, setFocus] = useState<number | null>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  // What had the focus is gone (a chat put away, an ask answered), and says nothing when it goes.
  // The chat that has its place now takes it, so the keys go on from there; else the chat box.
  useLayoutEffect(() => {
    const el = section.current
    if (focus === null || !el || el.contains(document.activeElement)) return
    setFocus(null)
    if (!on || document.activeElement !== document.body) return
    const items = [...el.querySelectorAll<HTMLElement>('li:not([inert]) > [data-home-item]')]
    if (items.length) items[Math.min(focus, items.length - 1)]!.focus({ preventScroll: true })
    else backToBox(el)
  })
  return {
    held: pointer || focus !== null,
    setFocus,
    pointerMoves: () => {
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setPointer(false), HOLD_MS)
      setPointer(true)
    },
    pointerLeaves: () => {
      clearTimeout(timer.current)
      setPointer(false)
    },
  }
}

export function Home({
  on,
  covered = false,
  hasTab,
  onOpen,
}: {
  /** The page is the one shown. */
  on: boolean
  /** Something stands over it (the theme editor's example): nothing of it can be reached. */
  covered?: boolean
  /** Whether a chat is open in a tab: then that one comes up, and this page stays as it is. */
  hasTab: (chat: string) => boolean
  onOpen: (chat: string, another: boolean) => void
}) {
  const section = useRef<HTMLElement>(null)
  const look = useHomeLook()
  const colours = useHomeColours()
  const { place, sliding } = usePlace(section, on)
  const { behind, open } = useHomeGround(look, place?.width)
  const { lettered, letters } = useTitleFont(place?.family)
  const { held, setFocus, pointerMoves, pointerLeaves } = useHold(section, on)
  const [renaming, setRenaming] = useState<string | null>(null)
  /** What the field a chat is renamed in says now. */
  const typed = useRef<string | null>(null)
  /** The keys were used last: only what has the focus is lit, not also what the pointer is on. */
  const [keys, setKeys] = useState(false)
  const [menu, setMenu] = useState<string | null>(null)
  const busy = renaming !== null || menu !== null
  const quiet = look === 'quiet'
  const { known, entries } = useHomeEntries(on, held || busy, quiet ? QUIET_MOST : MOST)
  const { project } = useWorkspace()
  const [guess] = useState(() => rememberedCount() ?? 3)
  const [arrive] = useState(() => !arrived && !reducedMotion())
  // The first pictures of a window wait for a free moment; later visits have them at once.
  const [first] = useState(() => !arrived)
  const painted = usePainted(arrive)
  const live = useBackdropAwake(on)
  const count = known ? entries.length : guess
  const width = place?.width ?? 0
  const height = place?.height ?? 0
  const rest = place?.rest ?? 0
  const scale = place?.scale ?? 1
  const cell = cellOf(width, scale, colours.grain)
  const step = quiet ? undefined : stepOf(colours, cell)
  const space = { width, height, box: rest, count, scale, step }
  // The bands go up for a box that grew, once it has used up the space over it, and for a note.
  const grown = place?.grown ?? 0
  const over = place?.over ?? 0
  const layout = quiet ? null : homeLayout(space)
  const calm = quiet ? quietLayout(space) : null
  const { gap, box, cx, cy, bands } = (layout ?? calm)!
  const lift = roomFor(grown, over, gap)

  useEffect(() => {
    arrived = true
  }, [])

  useEffect(() => {
    if (known) rememberCount(entries.length)
  }, [known, entries.length])

  // The chat being renamed has no band any more, and its field went with it, saying nothing: it is
  // gone, or the window has become too low for it. What was typed by then holds.
  const named = renaming !== null && entries.findIndex((one) => one.id === renaming)
  useEffect(() => {
    if (named === false || !known || !width || (named >= 0 && named < bands.length)) return
    const name = typed.current?.trim()
    if (named >= 0 && name) renameChat(renaming!, name)
    typed.current = null
    setRenaming(null)
  }, [named, known, width, bands.length, renaming])

  // Where the chat box stands: said on the page, which the box and this share.
  useLayoutEffect(() => {
    const page = section.current?.parentElement
    if (!page || !width) return
    page.style.setProperty('--home-gap', `${gap}px`)
    page.style.setProperty('--home-box', `${box}px`)
    page.style.setProperty('--home-over', `${rest + grown + over}px`)
  }, [width, gap, box, rest, grown, over])

  // The film of its going is one picture for the whole page, made in the frame a chat opens in: its
  // cells are never finer than the app's own, so it costs the same in every theme.
  const coarse = Math.max(cell, cellOf(width, scale))
  const leaving = useRef({ x: 0, y: 0, cell: coarse, ground: colours.ground })
  useLayoutEffect(() => {
    leaving.current = { x: cx, y: cy - lift, cell: coarse, ground: colours.ground }
  }, [cx, cy, lift, coarse, colours.ground])
  useLayoutEffect(() => {
    const el = section.current
    return () => {
      if (el) carryOff(el, leaving.current)
    }
  }, [])

  // Everywhere else a chat has its band's colour (slot.ts).
  const onBands = entries.flatMap((one) => (one.kind === 'chat' ? [one.id] : [''])).join('\n')
  useEffect(() => showBands(onBands.split('\n')), [onBands])

  const begin = (id: StartId) => {
    if (id === 'clone') return openNewProject('clone')
    if (id === 'project') return openNewProject('empty')
    if (id === 'import') return askSettings('import')
    const page = section.current
    void openFolder().then(() => page && backToBox(page))
  }

  const pick = (entry: HomeEntry, title: HTMLElement | null, another: boolean) => {
    if (entry.kind === 'start') return begin(entry.id)
    pointAt(undefined)
    // The chat has the colour of the band it was opened from.
    keepBand(entry.id, entries.indexOf(entry))
    // The page becomes the chat, unless the chat is somewhere else: then nothing leaves here.
    if (!another && !hasTab(entry.id)) {
      const from = boxOn(section.current?.parentElement ?? null)
      if (from) boxLeaves(from.getBoundingClientRect())
      if (title) flyTitle(title)
      homeLeaves()
    }
    onOpen(entry.id, another)
  }

  const openMenu = (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) => {
    /** The focus goes where the pick leads: the field with the chat's name, the chat's own tab. */
    let led = false
    const asked = askChatMenu({
      chat: entry.id,
      anchor: button.querySelector<HTMLElement>('.f-home__words') ?? button,
      back: button,
      fromKeys: !point,
      point,
      onRename: () => {
        led = true
        typed.current = null
        setRenaming(entry.id)
      },
      onOpened: () => {
        led = true
        onOpen(entry.id, true)
      },
      onClose: () => {
        setMenu((was) => (was === entry.id ? null : was))
        // Picked with the mouse, the menu gives the focus to nobody, and takes it along as it goes.
        const focus = document.activeElement
        const lost = !focus || focus === document.body || focus.closest('.nd-menu') !== null
        if (!led && lost && section.current) backToBox(section.current)
      },
    })
    if (asked) setMenu(entry.id)
  }

  const rename = (id: string, title: string | null, byKey: boolean) => {
    if (title) renameChat(id, title)
    typed.current = null
    setRenaming(null)
    // Ended with the pointer, the focus is where the person put it: often in the chat box.
    if (!byKey) return
    const row = section.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`)
    row?.focus({ preventScroll: true })
  }

  const shown = known && lettered ? entries : null
  const same = {
    entries: shown,
    lift,
    height,
    colours,
    cell,
    idle: first,
    sliding,
    renaming,
    typed,
    menu,
    onRename: rename,
    onPick: pick,
    onMenu: openMenu,
  }
  return (
    <>
      {behind !== 'bands' && behind !== 'off' && <HomeBackdrop calm={quiet} />}
      <section
        ref={section}
        className="f-home"
        inert={covered}
        data-look={look}
        data-wallpaper={open || undefined}
        data-arrive={arrive || undefined}
        data-live={live || undefined}
        data-busy={busy || undefined}
        data-keys={keys || undefined}
        data-folder={project === NO_FOLDER.id ? undefined : ''}
        aria-label={
          entries.some((one) => one.kind === 'chat') ? HOME_WORDS.list : HOME_WORDS.starts
        }
        onPointerMove={() => {
          pointerMoves()
          setKeys(false)
        }}
        onPointerLeave={pointerLeaves}
        onKeyDownCapture={() => setKeys(true)}
        onFocus={(e) => {
          const row = e.target.closest('li')
          setFocus(row ? [...row.parentElement!.children].indexOf(row) : 0)
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocus(null)
        }}
      >
        <h1 className="yl-sr">{HOME_WORDS.title}</h1>
        {place && painted && calm && (
          <Quiet {...same} layout={calm} family={letters} arcs={behind === 'bands'} />
        )}
        {place && painted && layout && (
          <Bands
            {...same}
            layout={layout}
            open={open}
            family={letters}
            still={!on}
            live={live}
          />
        )}
      </section>
    </>
  )
}
