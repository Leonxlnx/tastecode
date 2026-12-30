/**
 * Edits what stands over New chat's box, in the box itself: its words make room for the editor's
 * and come back after it, on the same card, so nothing grows, moves or covers the page. The foot
 * says what can be changed, one thing at a time; the face above changes with every touch, and the
 * round button is Done where Send was.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { SendIcon } from '../../icons'
import { useLinger } from '../../linger'
import { CheckIcon } from '../../pages/NavIcons'
import { SwapText } from '../../pages/SwapText'
import { Range } from './Range'
import { HOURS_24 } from './ClockFace'
import { ColourPanel } from './ColourPanel'
import { useDrawings } from './drawings'
import {
  DEFAULT_FACE,
  DEFAULT_LOOK,
  MOST_PHRASES,
  phrasesOf,
  sameFace,
  setFace,
  useFace,
  type FaceId,
} from './face'
import { LetterPad } from './LetterPad'
import { Looks } from './Looks'
import { wishOf } from './make'
import { CHANGE_FORM, DrawnOne, MAKE_FORM, MakeOne, NOTHING, type Asked } from './MakeOne'
import { Says, SUGGEST_FORM } from './Says'
// The second goes on from the first, so in this order wherever it is loaded from.
import '../../styles/features/home.css'
import '../../styles/features/home-edit.css'

/** `own` is what only that style has: its words, its hours, or what is to change about a drawing. */
type Tab = 'style' | 'colour' | 'letters' | 'own' | 'make'
const TABS: readonly Tab[] = ['style', 'colour', 'letters', 'own', 'make']
const LEAVE_MS = 160

function nameOf(tab: Tab, face: FaceId) {
  if (tab === 'style') return 'Style'
  if (tab === 'colour') return 'Color'
  if (tab === 'letters') return face === 'drawn' ? 'Size' : 'Letters'
  if (tab === 'make') return 'Make one'
  return face === 'drawn' ? 'Change' : face === 'clock' ? 'Clock' : 'Words'
}

function Switch({
  label,
  on,
  onChange,
}: {
  label: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      className="f-option"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
    >
      {label}
      <span className="yl-switch" data-on={on || undefined} aria-hidden />
    </button>
  )
}

export function FaceEditor({
  open,
  anchor,
  standing,
  onSay,
  onClose,
}: {
  open: boolean
  /** What it edits: a press there is its own. */
  anchor: RefObject<HTMLElement | null>
  /** Where the face and the box stand (home.css). */
  standing: Record<`data-${string}`, string | boolean | undefined>
  /** Shows the phrase being written, by its place. */
  onSay: (nth: number) => void
  onClose: () => void
}) {
  const face = useFace()
  const drawings = useDrawings()
  const sheet = useRef<HTMLDivElement>(null)
  // It stays there once opened, so it can also leave in a movement.
  const [used, setUsed] = useState(false)
  if (open && !used) setUsed(true)

  const drawing =
    face.face === 'drawn' ? drawings.find((one) => one.id === face.drawing) : undefined
  // One that is gone is the clock (HomeFace.tsx).
  const now: FaceId = face.face === 'drawn' && !drawing ? 'clock' : face.face
  const there = (tab: Tab) => now !== 'none' || tab === 'style' || tab === 'make'

  // `way`: which side what comes comes from.
  const [{ tab: picked, way }, setTab] = useState<{ tab: Tab; way: 1 | -1 }>({
    tab: 'style',
    way: 1,
  })
  const go = (to: Tab) =>
    setTab((last) => ({ tab: to, way: TABS.indexOf(to) < TABS.indexOf(last.tab) ? -1 : 1 }))
  const tab = there(picked) ? picked : 'style'
  const panels = useLinger([tab], String, LEAVE_MS)

  const [asked, setAsked] = useState(NOTHING)
  // What is to change about a drawing stays with that one: beside it, another may be chosen.
  const [changes, setChanges] = useState<Readonly<Record<string, Asked>>>({})
  const change = (drawing && changes[drawing.id]) ?? NOTHING
  const [about, setAbout] = useState<string | null>(null)

  // Opened on what needs a look: a drawing that failed says why.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setAbout(null)
    if (open) setTab({ tab: drawing && drawing.state !== 'done' ? 'own' : 'style', way: 1 })
  }

  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    if (!open) return
    sheet.current
      ?.querySelector<HTMLElement>(
        '.f-panel:not([inert]) [aria-checked="true"], [role="tab"][aria-selected="true"]',
      )
      ?.focus({ preventScroll: true })
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element
      if (sheet.current?.contains(target) || anchor.current?.contains(target)) return
      // A picture seen in full and a menu hang on the page, not in here.
      if (target.closest?.('.yl-view, .yl-dd')) return
      close.current()
    }
    const page = sheet.current?.closest('.nd-body')
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      // Not one meant for what is over it (search, a menu) or for another page.
      const on = document.activeElement
      const own = !on || on === document.body || sheet.current?.contains(on)
      if (!(own || anchor.current?.contains(on)) || !page?.hasAttribute('data-on')) return
      e.preventDefault()
      e.stopPropagation()
      // Out of a phrase first, then out of here.
      if (on?.closest(`#${SUGGEST_FORM}`)) setAbout(null)
      if (on?.closest('.f-say'))
        sheet.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
      else close.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKey, true)
      // The box is back: so is the caret in it.
      const field = page?.querySelector<HTMLElement>('.yl-chat__field')
      requestAnimationFrame(() => {
        const on = document.activeElement
        if (!on || on === document.body || page?.querySelector('.f-home-edit')?.contains(on))
          field?.focus({ preventScroll: true })
      })
    }
  }, [open, anchor])

  if (!used) return null

  const onTabKey = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (!by) return
    e.preventDefault()
    const all = TABS.filter(there)
    const to = all[(all.indexOf(tab) + by + all.length) % all.length]!
    go(to)
    sheet.current?.querySelector<HTMLElement>(`[data-tab='${to}']`)?.focus()
  }
  // What the round button sends, once there is something to send.
  const says = now === 'dots' || now === 'braces'
  const room = phrasesOf(face.words).length < MOST_PHRASES
  const asking =
    tab === 'make'
      ? wishOf(asked.text) && MAKE_FORM
      : tab === 'own' && drawing?.state === 'done'
        ? wishOf(change.text) && CHANGE_FORM
        : tab === 'own' && says && room && about !== null && SUGGEST_FORM
  const sends = asking === SUGGEST_FORM ? 'Ask for some' : asking ? 'Draw it' : ''
  const look = { ...DEFAULT_LOOK, face: face.face, drawing: face.drawing }
  const changed = !sameFace(face, look)

  const panel = (one: string) => {
    if (one === 'style')
      return <Looks face={face} chosen={drawing?.id ?? now} drawings={drawings} />
    if (one === 'colour') return <ColourPanel face={face} />
    if (one === 'make') return <MakeOne asked={asked} onAsked={setAsked} onSent={() => go('own')} />
    if (one === 'letters')
      return (
        <div className="f-letters" data-only={drawing ? '' : undefined}>
          {!drawing && <LetterPad width={face.width} weight={face.weight} onChange={setFace} />}
          <div className="f-size">
            <span aria-hidden>A</span>
            <Range
              label="Size"
              value={face.size}
              min={0}
              max={100}
              step={1}
              first={DEFAULT_FACE.size}
              onChange={(size) => setFace({ size })}
            />
            <span aria-hidden>A</span>
          </div>
        </div>
      )
    if (drawing)
      return (
        <DrawnOne
          key={drawing.id}
          one={drawing}
          asked={change}
          onAsked={(to) =>
            setChanges((all) => ({ ...all, [drawing.id]: to(all[drawing.id] ?? NOTHING) }))
          }
          onStopped={(back) => {
            setAsked(back)
            go('make')
          }}
        />
      )
    if (now === 'clock')
      return (
        <div className="f-options">
          <Switch label="Date" on={face.day} onChange={(day) => setFace({ day })} />
          <Switch
            label="24 hours"
            on={face.hours24 ?? HOURS_24}
            onChange={(hours24) => setFace({ hours24 })}
          />
        </div>
      )
    return <Says words={face.words} about={about} onAbout={setAbout} onSay={onSay} />
  }

  return (
    <div
      ref={sheet}
      {...standing}
      className="f-home-edit"
      role="dialog"
      aria-label="What stands over the chat box"
      data-open={open || undefined}
      inert={!open}
    >
      <div className="f-panels" data-way={way}>
        {panels.map(({ key, item, gone }) => (
          <div
            key={key}
            className="f-panel"
            role="tabpanel"
            aria-label={nameOf(item as Tab, now)}
            data-panel={item}
            data-gone={gone || undefined}
            inert={gone}
          >
            {panel(item)}
          </div>
        ))}
      </div>
      <div className="f-tabs">
        <div className="f-tabs__all" role="tablist" aria-label="Edit" onKeyDown={onTabKey}>
          {TABS.map((one) => (
            <button
              key={one}
              type="button"
              className="f-tab"
              role="tab"
              data-tab={one}
              data-off={!there(one) || undefined}
              inert={!there(one)}
              aria-selected={tab === one}
              tabIndex={tab === one ? 0 : -1}
              onClick={() => go(one)}
            >
              <SwapText text={nameOf(one, now)} />
            </button>
          ))}
          <span className="f-tabs__at" aria-hidden />
        </div>
        <button
          type="button"
          className="f-home-edit__reset"
          data-off={!changed || undefined}
          inert={!changed}
          onClick={() => setFace(DEFAULT_LOOK)}
        >
          Reset
        </button>
      </div>
      <button
        type={sends ? 'submit' : 'button'}
        className="f-home-edit__done"
        aria-label={sends || 'Done'}
        title={sends || 'Done'}
        data-sends={!!sends || undefined}
        {...(asking ? { form: asking } : { onClick: onClose })}
      >
        <span>
          <CheckIcon size={17} />
        </span>
        <span>
          <SendIcon />
        </span>
      </button>
    </div>
  )
}
