/**
 * The first start's steps, over the whole window on New chat's own backdrop (steps.tsx says what
 * each step offers). One idea carries it: every coding agent you use, gathering into one calm
 * place. So three things persist across the steps and move (motion.ts):
 *
 * - the flock: the six agents' marks, drawn once over every step and moved to each step's slots
 *   (they gather into the welcome's row, take their tiles on the agents step, come to full colour
 *   when signed in, wait small beside the later steps' titles, and land in the chat box);
 * - the surface: one calm panel of the chat box's material behind every step, as wide as New
 *   chat's chat box, its top at one anchor, its height moving in one piece;
 * - the foot: Back, where the flow stands (a pill that travels along its track) and the step's
 *   actions.
 * Only words swap: the old ones are fully out before the new ones come in. A step already seen
 * does not replay its entrance, and with reduced motion every state is reached at once.
 *
 * Enter runs the main action (it has the focus as each step comes up), Tab reaches every
 * control, a screen reader hears each step's name and place.
 */
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { useAgents } from '../../agents'
import { RunningIcon } from '../../icons'
import { useNewProject } from '../../projectDialog'
import { ProviderLogo } from '../../ProviderLogo'
import { HomeBackdrop } from '../backdrop/home'
import { WindowControls } from '../../WindowControls'
import { useSetup } from '../agentset/store'
import { foundNone, useImports } from '../imports/imports'
import { firstStartRoster, markOf } from './roster'
import { finishOnboard, goToStep, STEPS, useOnboardAsked, useOnboardKept, type Step } from './state'
import { useStepView, WelcomeMark, type StepMoves, type StepView } from './steps'
import {
  leaveInto,
  moveFoot,
  placeFlock,
  resizeSurface,
  spotsOf,
  stillMotion,
  wordsOut,
  type FlockMove,
  type Spot,
} from './motion'
import '../../styles/features/onboard.css'

const typesOrActs = (el: EventTarget) =>
  el instanceof HTMLElement &&
  !!el.closest('button, a, input, textarea, select, [role="switch"], [role="checkbox"]')

/** The steps this profile walks: the chats step only while chats may still be found or were. */
export function visibleSteps(imports: ReturnType<typeof useImports>, up?: Step): Step[] {
  const none = foundNone(imports) && !imports.job
  // The step that is up stays, even once its chats are all in.
  return STEPS.filter((one) => one !== 'chats' || !none || up === 'chats')
}

function Pager({ at, count }: { at: number; count: number }) {
  return (
    <span className="f-onboard__dots" aria-hidden>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className="f-onboard__dot" data-on={index === at || undefined} />
      ))}
      <span className="f-onboard__here" style={{ '--at': at } as CSSProperties} />
    </span>
  )
}

/** The promise, word by word, so the first paint can set it in one reading pass. */
function Words({ text }: { text: string }) {
  // Each line rises as one, the second a beat after the first: the words of a line share its
  // index (read once from the laid-out text, before the first paint).
  const spans = useRef<HTMLSpanElement[]>([])
  useLayoutEffect(() => {
    const tops = [...new Set(spans.current.map((one) => one.offsetTop))].sort((a, b) => a - b)
    for (const one of spans.current)
      one.style.setProperty('--w', String(tops.indexOf(one.offsetTop) * 3))
  }, [text])
  return text.split(' ').map((word, index, all) => (
    // The space stands between the words, not in them: at a line's end it would count as width and
    // push the line off the middle.
    <Fragment key={index}>
      <span
        ref={(el) => {
          if (el) spans.current[index] = el
        }}
        className="f-onboard__word"
      >
        {word}
      </span>
      {index < all.length - 1 ? ' ' : ''}
    </Fragment>
  ))
}

/** What changes with the step: its words and its content. */
function Content({
  step,
  view,
  at,
  count,
}: {
  step: Step
  view: StepView
  at: number
  count: number
}) {
  const titleId = `f-onboard-title-${step}`
  return (
    <div
      className="f-onboard__step"
      data-step={step}
      data-hero={view.hero || undefined}
      key={step}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-of`}
    >
      {view.hero && <WelcomeMark />}
      <div className="f-onboard__head">
        <h1 id={titleId} className="f-onboard__title f-onboard__w">
          {view.hero ? <Words text={view.title} /> : view.title}
        </h1>
        {view.aside}
      </div>
      <span id={`${titleId}-of`} className="f-onboard__sr">
        Step {at + 1} of {count}
      </span>
      {view.lead && <p className="f-onboard__lead f-onboard__w">{view.lead}</p>}
      {view.body && <div className="f-onboard__body">{view.body}</div>}
      {view.hero && (
        <div className="f-onboard__hero-acts">
          {view.primary && (
            <button className="f-onboard__go" data-primary="" onClick={view.primary.run}>
              {view.primary.label}
            </button>
          )}
          {view.skip && (
            <button className="f-onboard__skip" onClick={view.skip.run}>
              {view.skip.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** The foot every step after the welcome shares; only its labels change. */
function Foot({
  view,
  at,
  count,
  onBack,
}: {
  view: StepView
  at: number
  count: number
  onBack?: () => void
}) {
  return (
    <div className="f-onboard__foot">
      <span className="f-onboard__start">
        {onBack && !view.busy && (
          <button className="f-onboard__back" onClick={onBack}>
            Back
          </button>
        )}
      </span>
      <Pager at={at} count={count} />
      <span className="f-onboard__end" key={view.title}>
        {view.skip && (
          <button
            className="f-onboard__skip"
            aria-label={view.skip.aria}
            disabled={view.skip.disabled}
            onClick={view.skip.run}
          >
            {view.skip.label}
          </button>
        )}
        {view.primary?.working && (
          <span className="f-onboard__go" data-quiet="" data-working="" role="status">
            <RunningIcon kind="loop" />
            {view.primary.label}
          </span>
        )}
        {view.primary && !view.primary.disabled && !view.primary.working && (
          <button
            className="f-onboard__go"
            data-primary=""
            data-quiet={view.primary.quiet || undefined}
            onClick={view.primary.run}
          >
            {view.primary.label}
          </button>
        )}
        {/* Kept while there is nothing to go on with yet: Not now stays where it is. */}
        {view.reserve && (!view.primary || (view.primary.disabled && !view.primary.working)) && (
          <span className="f-onboard__go-slot" aria-hidden />
        )}
      </span>
    </div>
  )
}

/** A move between steps on its way. */
type Pending = { dir: 1 | -1 }

export function Onboarding({
  onDone,
  onLeave,
}: {
  /** Once the steps are finished (the app is told at once, under the leaving layer). */
  onDone?: () => void
  /** The steps are leaving: keep them drawn until the answered function is called. */
  onLeave?: () => () => void
}) {
  const kept = useOnboardKept()
  // Asked for again from Settings: the app is already lit, so the layer comes in over it
  // instead of rising from the dark of a first start.
  const again = useOnboardAsked() > 0
  const imports = useImports()
  const keptStep: Step = (STEPS as readonly string[]).includes(kept ?? '')
    ? (kept as Step)
    : 'welcome'
  const steps = visibleSteps(imports, keptStep)
  const frozen = useRef<Step | null>(null)
  // A step left out (no earlier chats) stands for the next one that is there.
  const live: Step =
    steps.find((one) => STEPS.indexOf(one) >= STEPS.indexOf(keptStep)) ?? steps.at(-1)!
  const step = frozen.current ?? live
  const at = Math.max(0, steps.indexOf(step))
  const root = useRef<HTMLDialogElement>(null)
  const ground = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const echoes = useRef<HTMLDivElement>(null)
  const flock = useRef<HTMLDivElement>(null)
  const pending = useRef<Pending | null>(null)
  const seen = useRef(new Set<Step>())
  const shown = useRef<Step | null>(null)
  const height = useRef(0)
  const placed = useRef(new Map<string, Spot | null>())
  // Where the foot stood (its offset in the column), so it can travel when the content changes.
  const footAt = useRef<number | null>(null)
  const followFoot = () => {
    const foot = box.current?.querySelector<HTMLElement>('.f-onboard__foot')
    if (!foot) return void (footAt.current = null)
    const now = foot.offsetTop
    // From where it is drawn this moment (a move under way included), so a second change of the
    // content mid-move continues the move instead of starting over.
    const drawn = getComputedStyle(foot).transform
    const moving = drawn && drawn !== 'none' ? new DOMMatrixReadOnly(drawn).m42 : 0
    if (footAt.current !== null) moveFoot(foot, footAt.current + moving, now)
    footAt.current = now
  }
  // The welcome's gathering waits until its places are laid out (the steps' styles load with them).
  const gatherDue = useRef(false)
  const [leaving, setLeaving] = useState(false)

  const setup = useSetup()
  const { agents } = useAgents()
  const roster = firstStartRoster(setup.roster)
  const signed = new Set(
    roster
      .filter((choice) =>
        agents.find((one) => one.id === choice.id)?.accounts.some((one) => one.signedIn),
      )
      .map((choice) => choice.id),
  )
  // Waiting for the person to finish signing in: the mark breathes (a waiting state may live).
  const waiting = new Set(
    roster
      .filter((choice) =>
        agents.find((one) => one.id === choice.id)?.accounts.some((one) => one.signingIn),
      )
      .map((choice) => choice.id),
  )

  const liveStep = () =>
    box.current?.querySelector<HTMLElement>('.f-onboard__step:not(.f-onboard__echo)') ?? null

  /** Every mark to where the step that is up has a place for it. */
  const placeMarks = (how: FlockMove) => {
    const layer = flock.current
    const el = liveStep()
    if (!layer || !el) return
    const marks = new Map<string, HTMLElement>()
    for (const mark of layer.querySelectorAll<HTMLElement>('[data-mark]'))
      marks.set(mark.dataset.mark!, mark)
    const spots = spotsOf(el, layer)
    if (gatherDue.current) {
      if (spots.size === 0) return
      gatherDue.current = false
      how = 'gather'
    }
    placeFlock(marks, spots, placed.current, how)
  }

  /** Every way to another step comes through here, so the old words can leave first. */
  const go = (target: Step) => {
    if (leaving || target === step) return
    const dir: 1 | -1 = steps.indexOf(target) > at ? 1 : -1
    const from = liveStep()
    if (from && echoes.current && !stillMotion()) {
      wordsOut(from, echoes.current, dir)
      // The foot's actions leave with the words; the new ones come in with the new words.
      const end = box.current?.querySelector<HTMLElement>('.f-onboard__end')
      if (end) wordsOut(end, echoes.current, dir, true)
    }
    pending.current = { dir }
    goToStep(target)
  }

  const done = () => {
    if (leaving) return
    const finish = () => {
      finishOnboard()
      onDone?.()
    }
    const dialog = root.current
    if (stillMotion() || !dialog || !ground.current || !box.current || !surface.current || !onLeave)
      return finish()
    // The app is drawn under the layer first, so nothing heavy runs while things move.
    frozen.current = step
    setLeaving(true)
    const left = onLeave()
    finish()
    requestAnimationFrame(() =>
      leaveInto(
        {
          dialog,
          ground: ground.current!,
          box: box.current!,
          surface: surface.current!,
          picked: box.current?.querySelector<HTMLElement>('.f-onboard__choice[data-on]'),
          words: [
            ...(box.current?.querySelectorAll<HTMLElement>(
              '.f-onboard__content, .f-onboard__foot',
            ) ?? []),
          ],
          marks: [...(flock.current?.querySelectorAll<HTMLElement>('[data-mark]') ?? [])],
        },
        () => left(),
      ),
    )
  }

  const moves: StepMoves = {
    next: () => {
      const next = steps[at + 1]
      if (next) go(next)
      else done()
    },
    skipAll: done,
    finish: done,
  }
  const view = useStepView(step, moves)
  const back = at > 0 ? () => go(steps[at - 1]!) : undefined

  // Each step's entrance: the first paint, forward, back, or (seen before) a short return; the
  // marks move to their new places.
  useLayoutEffect(() => {
    if (shown.current === step) return
    const el = liveStep()
    const move = pending.current
    pending.current = null
    const first = shown.current === null
    shown.current = step
    if (!el) return
    const again = seen.current.has(step)
    seen.current.add(step)
    el.dataset.enter = first ? 'first' : move?.dir === -1 ? 'back' : again ? 'again' : 'forward'
    // The first paint's light (onboard.css), keyed on the dialog itself: a :has() on the whole
    // window made every step change re-check the tree.
    if (first && step === 'welcome') root.current?.setAttribute('data-first', '')
    else root.current?.removeAttribute('data-first')
    const frame = box.current
    if (frame) {
      frame.dataset.dir = move?.dir === -1 ? 'back' : 'forward'
      // No hover from a pointer parked where the new step put a row, until it moves.
      frame.dataset.still = ''
      root.current?.addEventListener('pointermove', () => delete frame.dataset.still, {
        once: true,
      })
    }
    if (first && step === 'welcome') {
      gatherDue.current = true
      placeMarks('gather')
      if (gatherDue.current) requestAnimationFrame(() => placeMarks('gather'))
    } else placeMarks(first ? 'instant' : 'move')
    followFoot()
  }, [step])

  // A sign-in (the ready group changes) or the roster arriving: the marks follow. Only then:
  // finding the slots reads layout, and the stores render this many times a second while chats
  // come in. Growth and window resizes are the ResizeObservers' (below).
  const signedKey = [...signed].join(' ')
  useLayoutEffect(() => {
    if (shown.current === step) placeMarks('move')
  }, [signedKey, roster.length, setup.known])

  // The surface follows the step's height in one move; a window resize moves nothing.
  useLayoutEffect(() => {
    const el = box.current
    const panel = surface.current
    const room = stage.current
    if (!el || !panel || !room || typeof ResizeObserver === 'undefined') return
    height.current = el.getBoundingClientRect().height
    const grow = new ResizeObserver(() => {
      const now = el.getBoundingClientRect().height
      resizeSurface(panel, height.current, now)
      height.current = now
      placeMarks('move')
      followFoot()
    })
    const fit = new ResizeObserver(() => placeMarks('instant'))
    grow.observe(el)
    fit.observe(room)
    const scrolled = () => placeMarks('instant')
    room.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      grow.disconnect()
      fit.disconnect()
      room.removeEventListener('scroll', scrolled)
    }
  }, [])

  // New project's dialog (the project step) opens over the window: the layer steps aside for it.
  const aside = useNewProject().open
  useEffect(() => {
    const el = root.current
    if (!el) return
    if (aside) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    } else if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal()
    } else el.setAttribute('open', '')
  }, [aside])

  useEffect(() => {
    const el = root.current
    if (!el || leaving) return
    const target =
      el.querySelector<HTMLElement>('.f-onboard__go:not(:disabled)') ??
      el.querySelector<HTMLElement>('.f-onboard__body button:not(:disabled)') ??
      el.querySelector<HTMLElement>('.f-onboard__skip')
    // Focus without the ring: a step that came up after a click shows no outline; Tab shows it.
    target?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
  }, [step, !!view.primary, !!view.primary?.disabled])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented || typesOrActs(e.target)) return
    if (!view.primary || view.primary.disabled || view.primary.working) return
    e.preventDefault()
    view.primary.run()
  }

  return (
    <dialog
      ref={root}
      className="f-onboard f-onboard--window"
      aria-label="Welcome"
      data-leaving={leaving || undefined}
      data-again={again || undefined}
      onKeyDown={onKeyDown}
      onCancel={(e) => e.preventDefault()}
    >
      <div className="f-onboard__ground" ref={ground}>
        <HomeBackdrop />
      </div>
      {/* A soft dusk under the words, so they read on any wallpaper without a panel. */}
      <div className="f-onboard__veil" aria-hidden />
      {/* The first paint's dark, lifting as the light arrives (onboard.css). */}
      <div className="f-onboard__dawn" aria-hidden />
      <div className="f-onboard__drag" aria-hidden />
      <WindowControls />
      <div className="f-onboard__stage" ref={stage} inert={leaving || undefined}>
        <div className="f-onboard__box" ref={box} data-hero={view.hero || undefined}>
          <div className="f-onboard__surface" ref={surface} aria-hidden />
          <div className="f-onboard__content">
            <Content step={step} view={view} at={at} count={steps.length} />
            {/* The step that just left, as a still copy on its way out (motion.ts). */}
            <div className="f-onboard__echoes" ref={echoes} aria-hidden />
          </div>
          {!view.hero && <Foot view={view} at={at} count={steps.length} onBack={back} />}
        </div>
      </div>
      <div className="f-onboard__flock" ref={flock} aria-hidden>
        {roster.map((choice) => (
          <span
            key={choice.id}
            className="f-onboard__flock-mark"
            data-mark={choice.id}
            data-agent={choice.id}
            data-signed={signed.has(choice.id) || undefined}
            data-waiting={waiting.has(choice.id) || undefined}
            data-recessed={(step === 'agents' && !signed.has(choice.id)) || undefined}
            style={{ opacity: 0 }}
          >
            {/* Not signed in yet on the agents step: a white silhouette; signed in, the mark
                blooms into its own colours (opacity only between the two). */}
            <span
              className="f-onboard__flock-ghost"
              style={{
                maskImage: `url("${markOf(choice)}")`,
                WebkitMaskImage: `url("${markOf(choice)}")`,
              }}
            />
            <span className="f-onboard__flock-inner">
              <ProviderLogo src={markOf(choice)} />
            </span>
          </span>
        ))}
      </div>
    </dialog>
  )
}
