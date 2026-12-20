/**
 * The first start's steps, over the whole window on New chat's own backdrop: a modal layer with
 * the product's large type and one main action per step (steps.tsx says what each step offers).
 * Every step has the same foot: Back on the left from the second step on, where the flow stands
 * in the middle, and on the right the quiet way past the step beside its main action. A step
 * with nothing to offer is left out (the chats step when no earlier chats were found), and the
 * indicator follows.
 *
 * Motion tells one story, every coding agent you use in one calm place (motion.ts does the
 * moves): the welcome gathers the agents' marks into one row; going on, the words leave in the
 * direction of travel while each mark that is on both steps (`data-carry`) flies to its new
 * place; finishing, the window's own surface settles into New chat's card and the app is there
 * around it. A step already seen does not replay its entrance, and with reduced motion every
 * state is reached at once.
 *
 * Enter runs the main action (it has the focus as each step comes up), Tab reaches every
 * control, a screen reader hears each step's name and place.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { useNewProject } from '../../projectDialog'
import { HomeBackdrop } from '../backdrop/home'
import { WindowControls } from '../../WindowControls'
import { offerOf, useImports } from '../imports/imports'
import { finishOnboard, goToStep, STEPS, useOnboardKept, type Step } from './state'
import { useStepView, WelcomeMark, type StepMoves, type StepView } from './steps'
import { carryIn, captureCarry, echoOut, leaveInto, stillMotion, type Carried } from './motion'
import '../../styles/features/onboard.css'

const typesOrActs = (el: EventTarget) =>
  el instanceof HTMLElement &&
  !!el.closest('button, a, input, textarea, select, [role="switch"], [role="checkbox"]')

/** The steps this profile walks: the chats step only while chats may still be found or were. */
export function visibleSteps(imports: ReturnType<typeof useImports>): Step[] {
  const settled = imports.known && !imports.scanning
  const none = settled && offerOf(imports).total === 0 && !imports.job
  return STEPS.filter((one) => one !== 'chats' || !none)
}

function Dots({ at, count }: { at: number; count: number }) {
  return (
    <span className="f-onboard__dots" aria-hidden>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className="f-onboard__dot" data-on={index === at || undefined} />
      ))}
      <span className="f-onboard__here" style={{ '--at': at } as CSSProperties} />
    </span>
  )
}

function Content({
  step,
  view,
  at,
  count,
  onBack,
}: {
  step: Step
  view: StepView
  at: number
  count: number
  onBack?: () => void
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
        <h1 id={titleId} className="f-onboard__title">
          {view.title}
        </h1>
        {view.aside}
      </div>
      <span id={`${titleId}-of`} className="f-onboard__sr">
        Step {at + 1} of {count}
      </span>
      {view.lead && <p className="f-onboard__lead">{view.lead}</p>}
      {view.body && <div className="f-onboard__body">{view.body}</div>}
      <div className="f-onboard__foot">
        <span className="f-onboard__start">
          {onBack && !view.busy && (
            <button className="f-onboard__back" onClick={onBack}>
              Back
            </button>
          )}
        </span>
        <Dots at={at} count={count} />
        <span className="f-onboard__end">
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
          {view.primary && (
            <button
              className="f-onboard__go"
              data-primary=""
              disabled={view.primary.disabled}
              onClick={view.primary.run}
            >
              {view.primary.label}
            </button>
          )}
        </span>
      </div>
    </div>
  )
}

/** A move between steps on its way: where it goes, and what the last step left behind. */
type Pending = { dir: 1 | -1; carried: Carried; echo: HTMLElement | null }

export function Onboarding({ onDone }: { onDone?: () => void }) {
  const kept = useOnboardKept()
  const imports = useImports()
  const steps = visibleSteps(imports)
  const keptStep: Step = (STEPS as readonly string[]).includes(kept ?? '')
    ? (kept as Step)
    : 'welcome'
  // A step left out (no earlier chats) stands for the next one that is there.
  const step: Step =
    steps.find((one) => STEPS.indexOf(one) >= STEPS.indexOf(keptStep)) ?? steps.at(-1)!
  const at = steps.indexOf(step)
  const root = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const echoes = useRef<HTMLDivElement>(null)
  const ground = useRef<HTMLDivElement>(null)
  const pending = useRef<Pending | null>(null)
  const seen = useRef(new Set<Step>())
  const shown = useRef<Step | null>(null)
  const [leaving, setLeaving] = useState(false)

  const currentStep = () => stage.current?.querySelector<HTMLElement>('.f-onboard__step') ?? null

  /** Every way to another step comes through here, so the last step can leave as it should. */
  const go = (target: Step) => {
    if (leaving || target === step) return
    const dir: 1 | -1 = steps.indexOf(target) > at ? 1 : -1
    const from = currentStep()
    const still = stillMotion()
    pending.current = {
      dir,
      carried: from && !still ? captureCarry(from) : new Map(),
      echo: from && !still && echoes.current ? echoOut(from, echoes.current, dir) : null,
    }
    goToStep(target)
  }

  const done = () => {
    if (leaving) return
    const finish = () => {
      finishOnboard()
      onDone?.()
    }
    if (stillMotion() || !ground.current || !stage.current) return finish()
    setLeaving(true)
    leaveInto(ground.current, stage.current, finish)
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

  // Each step's entrance: the first paint, forward, back, or (seen before) a short return.
  useLayoutEffect(() => {
    if (shown.current === step) return
    const el = currentStep()
    const move = pending.current
    pending.current = null
    const first = shown.current === null
    shown.current = step
    if (!el) return
    const again = seen.current.has(step)
    seen.current.add(step)
    // Back and a step seen before arrive whole and short; only a new step stages its parts.
    el.dataset.enter = first ? 'first' : move?.dir === -1 ? 'back' : again ? 'again' : 'forward'
    if (move && move.carried.size > 0) {
      const flown = carryIn(el, move.carried)
      // What flew over is no longer also in the leaving copy.
      if (move.echo)
        for (const key of flown)
          move.echo
            .querySelector<HTMLElement>(`[data-carry="${key}"]`)
            ?.style.setProperty('visibility', 'hidden')
      if (flown.length > 0) el.dataset.carried = ''
    }
  }, [step])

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
    if (!el) return
    const target =
      el.querySelector<HTMLElement>('.f-onboard__go:not(:disabled)') ??
      el.querySelector<HTMLElement>('.f-onboard__body button:not(:disabled)') ??
      el.querySelector<HTMLElement>('.f-onboard__skip')
    // Focus without the ring: a step that came up after a click shows no outline; Tab shows it.
    target?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
  }, [step, !!view.primary, !!view.primary?.disabled])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented || typesOrActs(e.target)) return
    if (!view.primary || view.primary.disabled) return
    e.preventDefault()
    view.primary.run()
  }

  return (
    <dialog
      ref={root}
      className="f-onboard f-onboard--window"
      aria-label="Welcome"
      data-leaving={leaving || undefined}
      onKeyDown={onKeyDown}
      onCancel={(e) => e.preventDefault()}
    >
      <div className="f-onboard__ground" ref={ground}>
        <HomeBackdrop />
      </div>
      <div className="f-onboard__drag" aria-hidden />
      <WindowControls />
      <div className="f-onboard__stage" ref={stage} inert={leaving || undefined}>
        <Content step={step} view={view} at={at} count={steps.length} onBack={back} />
        {/* The step that just left, as a still copy on its way out (motion.ts); React keeps
            nothing in here. */}
        <div className="f-onboard__echoes" ref={echoes} aria-hidden />
      </div>
    </dialog>
  )
}
