/**
 * The first start's steps, over the whole window on New chat's own backdrop: a modal layer with
 * the product's large type and one main action per step (steps.tsx says what each step offers).
 * Every step has the same foot: Back on the left from the second step on, where the flow stands
 * in the middle, and on the right the quiet way past the step beside its main action. A step
 * with nothing to offer is left out (the chats step when no earlier chats were found), and the
 * indicator follows.
 *
 * Enter runs the main action (it has the focus as each step comes up), Tab reaches every
 * control, a screen reader hears each step's name and place, and with reduced motion nothing
 * moves.
 */
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useNewProject } from '../../projectDialog'
import { HomeBackdrop } from '../backdrop/home'
import { WindowControls } from '../../WindowControls'
import { offerOf, useImports } from '../imports/imports'
import { finishOnboard, goToStep, STEPS, useOnboardKept, type Step } from './state'
import { useStepView, WelcomeMark, type StepMoves, type StepView } from './steps'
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
      data-hero={view.hero || undefined}
      key={step}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-of`}
    >
      {view.hero && <WelcomeMark />}
      <h1 id={titleId} className="f-onboard__title">
        {view.title}
      </h1>
      <span id={`${titleId}-of`} className="f-onboard__sr">
        Step {at + 1} of {count}
      </span>
      {view.lead && <p className="f-onboard__lead">{view.lead}</p>}
      {view.body && <div className="f-onboard__body">{view.body}</div>}
      <div className="f-onboard__foot">
        <span className="f-onboard__start">
          {onBack && (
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
  const done = () => {
    finishOnboard()
    onDone?.()
  }
  const moves: StepMoves = {
    next: () => {
      const next = steps[at + 1]
      if (next) goToStep(next)
      else done()
    },
    skipAll: done,
    finish: done,
  }
  const view = useStepView(step, moves)
  const back = at > 0 ? () => goToStep(steps[at - 1]!) : undefined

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
    target?.focus({ preventScroll: true })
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
      onKeyDown={onKeyDown}
      onCancel={(e) => e.preventDefault()}
    >
      <HomeBackdrop />
      <div className="f-onboard__drag" aria-hidden />
      <WindowControls />
      <div className="f-onboard__stage">
        <Content step={step} view={view} at={at} count={steps.length} onBack={back} />
      </div>
    </dialog>
  )
}
