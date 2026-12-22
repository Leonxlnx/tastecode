/**
 * New chat: the chat box low on the left and, around it, the chats that matter now, each on a band
 * that runs under its title, turns past the box and goes down beside it. The words are real
 * buttons; the light in the bands is drawn (paint.ts). Quiet (Settings › Appearance) has the box in
 * the same place, a short plain list over it and the wallpaper behind.
 *
 * The box is the page's own chat box, not a part of this: this measures it and says where it stands
 * (`--home-gap`, `--home-box` on the page; styles/features/home.css).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { renameChat } from '../../chat/store'
import { reducedMotion } from '../../pages/motion'
import { openNewProject } from '../../projectDialog'
import { NO_FOLDER } from '../../places'
import { openFolder, useWorkspace } from '../../workspace'
import { HomeBackdrop } from '../backdrop/home'
import { askChatMenu } from '../sidebar/menuAsk'
import { backToBox, boxLeaves, boxOn } from './bar'
import { Bands } from './Bands'
import { useHomeColours } from './colours'
import { rememberCount, rememberedCount, useHomeLook } from './config'
import { useHomeEntries, type HomeEntry } from './data'
import { carryOff, flyTitle, homeLeaves } from './flight'
import { homeLayout, MOST } from './layout'
import { QuietList } from './QuietList'
import { forgetWidths, HOME_WORDS } from './words'
import '../../styles/features/home.css'

/** New chat has shown in this window: it arrives once, later visits find it there. */
let arrived = false

/** The chat box's field at rest (`.yl-chat__field`, styles/desktop.css), if it cannot be read. */
const FIELD = 66
/** What a note over the box keeps free of the nearest band. */
const NOTE_ROOM = 12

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
  /** The interface's font, which the titles are measured in. */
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
  const zoom = (page as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  return {
    width: page.clientWidth,
    height: page.clientHeight,
    rest: box.offsetHeight - grown,
    grown,
    over,
    scale: (window.devicePixelRatio || 1) * zoom,
    family: getComputedStyle(page).fontFamily,
  }
}

const samePlace = (a: Place | null, b: Place | null) =>
  a === b || (!!a && !!b && (Object.keys(a) as (keyof Place)[]).every((key) => a[key] === b[key]))

/** The page's and the box's sizes, as they are and as they change. */
function usePlace(section: { current: HTMLElement | null }): Place | null {
  const [place, setPlace] = useState<Place | null>(null)
  useLayoutEffect(() => {
    const el = section.current
    const page = el?.parentElement
    const box = boxOn(page ?? null)
    if (!el || !page || !box) return
    const read = () => {
      const next = measure(el)
      if (next) setPlace((was) => (samePlace(was, next) ? was : next))
    }
    read()
    const sizes = new ResizeObserver(read)
    sizes.observe(page)
    sizes.observe(box)
    // A note over the box comes and goes without changing its size.
    const notes = new MutationObserver(read)
    notes.observe(box, { childList: true })
    addEventListener('resize', read)
    let gone = false
    void document.fonts?.ready.then(() => {
      if (gone) return
      forgetWidths()
      setPlace((was) => was && { ...was })
    })
    return () => {
      gone = true
      sizes.disconnect()
      notes.disconnect()
      removeEventListener('resize', read)
    }
  }, [section])
  return place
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

/** Somebody is about to pick a chat: the pointer moved over them just now, or one has the focus. */
function useHold() {
  const [held, setHeld] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  return {
    held,
    hold: (long: boolean) => {
      clearTimeout(timer.current)
      if (!long) timer.current = window.setTimeout(() => setHeld(false), 2500)
      setHeld(true)
    },
    release: () => {
      clearTimeout(timer.current)
      setHeld(false)
    },
  }
}

export function Home({
  on,
  onOpen,
}: {
  /** The page is the one shown. */
  on: boolean
  onOpen: (chat: string, another: boolean) => void
}) {
  const section = useRef<HTMLElement>(null)
  const look = useHomeLook()
  const colours = useHomeColours()
  const place = usePlace(section)
  const { held, hold, release } = useHold()
  const { known, entries } = useHomeEntries(on, held, MOST)
  const { project } = useWorkspace()
  const [guess] = useState(() => rememberedCount() ?? 3)
  const [arrive] = useState(() => !arrived && !reducedMotion())
  // The first pictures of a window wait for a free moment; later visits have them at once.
  const [first] = useState(() => !arrived)
  const painted = usePainted(arrive)
  const [renaming, setRenaming] = useState<string | null>(null)
  const quiet = look === 'quiet'

  const count = known ? entries.length : guess
  const width = place?.width ?? 0
  const height = place?.height ?? 0
  const rest = place?.rest ?? 0
  const scale = place?.scale ?? 1
  const layout = homeLayout({ width, height, box: rest, count, scale })
  // The drawing gives way to a box that grew, and to a note over it.
  const grown = place?.grown ?? 0
  const over = place?.over ?? 0
  const rise = Math.max(grown, over ? grown + over + NOTE_ROOM - layout.gap : 0)
  const cell = Math.max(1, Math.round((width < 760 ? 3 : width < 2100 ? 4 : 5) * scale)) / scale

  useEffect(() => {
    arrived = true
  }, [])

  useEffect(() => {
    if (known) rememberCount(entries.length)
  }, [known, entries.length])

  // Where the chat box stands: said on the page, which the box and this share.
  const { gap, box, cx, cy } = layout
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

  const pick = (entry: HomeEntry, title: HTMLElement | null, another: boolean) => {
    if (entry.kind === 'start') {
      if (entry.id !== 'folder') return openNewProject(entry.id === 'clone' ? 'clone' : 'empty')
      const page = section.current
      void openFolder().then(() => page && backToBox(page))
      return
    }
    if (!another) {
      const from = boxOn(section.current?.parentElement ?? null)
      if (from) boxLeaves(from.getBoundingClientRect())
      if (title) flyTitle(title)
      homeLeaves()
    }
    onOpen(entry.id, another)
  }

  const menu = (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) =>
    askChatMenu({
      chat: entry.id,
      anchor: button.querySelector<HTMLElement>('.f-home__words') ?? button,
      back: button,
      fromKeys: !point,
      point,
      onRename: () => setRenaming(entry.id),
      onClose: () => {},
    })

  const rename = (id: string, title: string | null) => {
    if (title) renameChat(id, title)
    setRenaming(null)
    const row = section.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`)
    row?.focus({ preventScroll: true })
  }

  const shown = known ? entries : null
  return (
    <>
      {quiet && <HomeBackdrop />}
      <section
        ref={section}
        className="f-home"
        data-look={look}
        data-arrive={arrive || undefined}
        data-folder={project === NO_FOLDER.id ? undefined : ''}
        aria-label={
          entries.some((one) => one.kind === 'chat') ? HOME_WORDS.list : HOME_WORDS.starts
        }
        onPointerMove={() => hold(false)}
        onPointerLeave={release}
        onFocus={() => hold(true)}
        onBlur={release}
      >
        <h1 className="yl-sr">{HOME_WORDS.title}</h1>
        {place &&
          painted &&
          (quiet ? (
            <QuietList
              entries={shown}
              renaming={renaming}
              onRename={rename}
              onPick={pick}
              onMenu={menu}
            />
          ) : (
            <Bands
              entries={shown}
              layout={layout}
              height={height}
              rise={rise}
              colours={colours}
              cell={cell}
              family={place.family}
              idle={first}
              still={!on}
              renaming={renaming}
              onRename={rename}
              onPick={pick}
              onMenu={menu}
            />
          ))}
      </section>
    </>
  )
}
