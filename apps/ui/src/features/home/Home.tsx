/**
 * New chat: the chat box low on the left and, around it, the chats that matter now, each on a band
 * that runs under its title, turns past the box and goes down beside it. The words are real
 * buttons; the light in the bands is drawn (paint.ts). Quiet (Settings › Appearance) is the same
 * figure turned down: a short list over the box and two arcs of light around both, or a wallpaper.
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
import { useBackdrop } from '../backdrop/config'
import { HomeBackdrop } from '../backdrop/home'
import { askChatMenu } from '../sidebar/menuAsk'
import { backToBox, boxLeaves, boxOn } from './bar'
import { Bands } from './Bands'
import { useHomeColours } from './colours'
import { rememberCount, rememberedCount, useHomeLook } from './config'
import { useHomeEntries, type HomeEntry } from './data'
import { carryOff, flyTitle, homeLeaves } from './flight'
import { homeLayout, MOST, quietLayout, roomFor } from './layout'
import { QuietArcs, QuietList } from './QuietList'
import { forgetWidths, HOME_WORDS, titleFont, type StartId } from './words'
import '../../styles/features/home.css'

/** New chat has shown in this window: it arrives once, later visits find it there. */
let arrived = false

/** The chat box's field at rest (`.yl-chat__field`, styles/desktop.css), if it cannot be read. */
const FIELD = 66

interface Place {
  width: number
  height: number
  /** The chat box's height at rest. */
  rest: number
  /** How much higher the box is now than at rest, and how far its notes reach over it. */
  grown: number
  over: number
  /** Device pixels per CSS pixel, the interface's own zoom included. */
  scale: number
  /** The titles' font, which they are measured in. */
  family: string
}

function measure(section: HTMLElement): Place | null {
  const page = section.parentElement
  const box = boxOn(page)
  if (!page || !box || page.clientWidth === 0) return null
  const field = box.querySelector<HTMLElement>('.yl-chat__field')
  const least = (field && parseFloat(getComputedStyle(field).minHeight)) || FIELD
  const grown = field ? Math.max(0, field.offsetHeight - least) : 0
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

/** Whether the titles' font is there, so that a title is never seen in another one first. */
function useTitleFont(family: string | undefined): boolean {
  const [ready, setReady] = useState(measuredIn)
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
  return family !== undefined && ready === family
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
function useHold() {
  const [pointer, setPointer] = useState(false)
  const [focus, setFocus] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  return {
    held: pointer || focus,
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
  hasTab,
  onOpen,
}: {
  /** The page is the one shown. */
  on: boolean
  /** Whether a chat is open in a tab: then that one comes up, and this page stays as it is. */
  hasTab: (chat: string) => boolean
  onOpen: (chat: string, another: boolean) => void
}) {
  const section = useRef<HTMLElement>(null)
  const look = useHomeLook()
  const { source } = useBackdrop()
  const colours = useHomeColours()
  const { place, sliding } = usePlace(section, on)
  const lettered = useTitleFont(place?.family)
  const { held, setFocus, pointerMoves, pointerLeaves } = useHold()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const busy = renaming !== null || menu !== null
  const { known, entries } = useHomeEntries(on, held || busy, MOST)
  const { project } = useWorkspace()
  const [guess] = useState(() => rememberedCount() ?? 3)
  const [arrive] = useState(() => !arrived && !reducedMotion())
  // The first pictures of a window wait for a free moment; later visits have them at once.
  const [first] = useState(() => !arrived)
  const painted = usePainted(arrive)
  const works = entries.some((one) => one.kind === 'chat' && one.reason === 'running')
  const live = useBackdropAwake(on && works)
  const quiet = look === 'quiet'
  const wallpaper = source !== 'bands' && source !== 'off'

  // The chat being renamed is gone: so is its field, which cannot say so itself.
  if (renaming !== null && known && !entries.some((one) => one.id === renaming)) setRenaming(null)

  const count = known ? entries.length : guess
  const width = place?.width ?? 0
  const height = place?.height ?? 0
  const rest = place?.rest ?? 0
  const scale = place?.scale ?? 1
  const space = { width, height, box: rest, count, scale }
  // The bands make room for a box that grew, once it has used up the space over it, and for a note.
  const grown = place?.grown ?? 0
  const over = place?.over ?? 0
  const still = homeLayout(space)
  const lift = roomFor(grown, over, still.gap)
  const layout = lift ? homeLayout({ ...space, grown: lift }) : still
  const cell = Math.max(1, Math.round((width < 760 ? 3 : width < 2100 ? 4 : 5) * scale)) / scale

  useEffect(() => {
    arrived = true
  }, [])

  useEffect(() => {
    if (known) rememberCount(entries.length)
  }, [known, entries.length])

  // Where the chat box stands: said on the page, which the box and this share.
  const { gap, box, cx } = still
  const { cy } = layout
  useLayoutEffect(() => {
    const page = section.current?.parentElement
    if (!page || !width) return
    page.style.setProperty('--home-gap', `${gap}px`)
    page.style.setProperty('--home-box', `${box}px`)
    page.style.setProperty('--home-over', `${rest + grown + over}px`)
  }, [width, gap, box, rest, grown, over])

  const bend = useRef({ x: 0, y: 0 })
  useLayoutEffect(() => {
    bend.current = { x: cx, y: cy }
  }, [cx, cy])
  useLayoutEffect(() => {
    const el = section.current
    return () => {
      if (el) carryOff(el, bend.current)
    }
  }, [])

  const begin = (id: StartId) => {
    if (id === 'clone') return openNewProject('clone')
    if (id === 'project') return openNewProject('empty')
    if (id === 'import') return askSettings('import')
    const page = section.current
    void openFolder().then(() => page && backToBox(page))
  }

  const pick = (entry: HomeEntry, title: HTMLElement | null, another: boolean) => {
    if (entry.kind === 'start') return begin(entry.id)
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
    const asked = askChatMenu({
      chat: entry.id,
      anchor: button.querySelector<HTMLElement>('.f-home__words') ?? button,
      back: button,
      fromKeys: !point,
      point,
      onRename: () => setRenaming(entry.id),
      onClose: () => setMenu((was) => (was === entry.id ? null : was)),
    })
    if (asked) setMenu(entry.id)
  }

  const rename = (id: string, title: string | null, byKey: boolean) => {
    if (title) renameChat(id, title)
    setRenaming(null)
    // Ended with the pointer, the focus is where the person put it: often in the chat box.
    if (!byKey) return
    const row = section.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`)
    row?.focus({ preventScroll: true })
  }

  const shown = known && lettered ? entries : null
  const calm = quiet ? quietLayout(space) : null
  return (
    <>
      {quiet && wallpaper && <HomeBackdrop />}
      <section
        ref={section}
        className="f-home"
        data-look={look}
        data-wallpaper={(quiet && wallpaper) || undefined}
        data-arrive={arrive || undefined}
        data-live={live || undefined}
        data-busy={busy || undefined}
        data-folder={project === NO_FOLDER.id ? undefined : ''}
        aria-label={
          entries.some((one) => one.kind === 'chat') ? HOME_WORDS.list : HOME_WORDS.starts
        }
        onPointerMove={pointerMoves}
        onPointerLeave={pointerLeaves}
        onFocus={() => setFocus(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false)
        }}
      >
        <h1 className="yl-sr">{HOME_WORDS.title}</h1>
        {place && painted && calm && source === 'bands' && (
          <QuietArcs
            layout={calm}
            height={height}
            colours={colours}
            cell={cell}
            idle={first}
            sliding={sliding}
          />
        )}
        {place && painted && calm && (
          <QuietList
            entries={shown}
            rows={calm.rows}
            card={wallpaper}
            renaming={renaming}
            menu={menu}
            onRename={rename}
            onPick={pick}
            onMenu={openMenu}
          />
        )}
        {place && painted && !calm && (
          <Bands
            entries={shown}
            layout={layout}
            height={height}
            colours={colours}
            cell={cell}
            family={place.family}
            idle={first}
            still={!on}
            sliding={sliding}
            live={live}
            renaming={renaming}
            menu={menu}
            onRename={rename}
            onPick={pick}
            onMenu={openMenu}
          />
        )}
      </section>
    </>
  )
}
