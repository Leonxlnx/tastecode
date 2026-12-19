/**
 * The first start's four steps in one of two shells (shell.ts): `page`, a sheet on New chat
 * where the old welcome sat, with Settings' sheets for the lists, or `window`, a modal layer over
 * the whole window on New chat's own backdrop, large calm type and one action per step. The steps'
 * words and actions are the same in both (steps.tsx).
 *
 * Enter goes on (the step's main button has the focus as each step comes up), Tab reaches every
 * control, a screen reader hears each step's name, and with reduced motion nothing moves.
 */
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useNewProject } from '../../projectDialog'
import { HomeBackdrop } from '../backdrop/home'
import { WindowControls } from '../../WindowControls'
import type { OnboardShell } from './shell'
import { finishOnboard, goToStep, nextOf, STEPS, useOnboardKept, type Step } from './state'
import { useStepView, type StepMoves, type StepView } from './steps'
import '../../styles/features/onboard.css'

const typesOrActs = (el: EventTarget) =>
  el instanceof HTMLElement && !!el.closest('button, a, input, textarea, select, [role="switch"]')

function Dots({ step }: { step: Step }) {
  const at = STEPS.indexOf(step)
  return (
    <span className="f-onboard__dots" aria-hidden>
      {STEPS.map((one, index) => (
        <span key={one} className="f-onboard__dot" data-on={index === at || undefined} />
      ))}
    </span>
  )
}

function Content({ step, view, shell }: { step: Step; view: StepView; shell: OnboardShell }) {
  const titleId = `f-onboard-title-${step}`
  const at = STEPS.indexOf(step) + 1
  return (
    <div
      className="f-onboard__step"
      key={step}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={`${titleId}-of`}
    >
      <h1 id={titleId} className="f-onboard__title">
        {view.title}
      </h1>
      <span id={`${titleId}-of`} className="f-onboard__sr">
        Step {at} of {STEPS.length}
      </span>
      {view.lead && <p className="f-onboard__lead">{view.lead}</p>}
      {view.body && (
        <div className="f-onboard__body">
          {shell === 'page' ? (
            <div className="yl-set__sheet">
              <div className="yl-set__card">{view.body}</div>
            </div>
          ) : (
            view.body
          )}
        </div>
      )}
      <div className="f-onboard__foot">
        <Dots step={step} />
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
      </div>
    </div>
  )
}

export function Onboarding({ shell, onDone }: { shell: OnboardShell; onDone?: () => void }) {
  const kept = useOnboardKept()
  const step: Step = (STEPS as readonly string[]).includes(kept ?? '') ? (kept as Step) : 'welcome'
  const root = useRef<HTMLElement>(null)
  const done = () => {
    finishOnboard()
    onDone?.()
  }
  const moves: StepMoves = {
    next: () => {
      const next = nextOf(step)
      if (next) goToStep(next)
      else done()
    },
    skipAll: done,
    finish: done,
  }
  const view = useStepView(step, moves)

  // New project's dialog (step 4) opens over the window: the modal layer steps aside for it.
  const aside = useNewProject().open
  useEffect(() => {
    const el = root.current
    if (!el || shell !== 'window' || !(el instanceof HTMLDialogElement)) return
    if (aside) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    } else if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal()
    } else el.setAttribute('open', '')
  }, [shell, aside])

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

  if (shell === 'page')
    return (
      <section
        ref={root}
        className="f-agentset-welcome f-onboard f-onboard--page"
        aria-label="Welcome"
        onKeyDown={onKeyDown}
      >
        <Content step={step} view={view} shell={shell} />
      </section>
    )
  return (
    <dialog
      ref={(el) => {
        root.current = el
      }}
      className="f-onboard f-onboard--window"
      aria-label="Welcome"
      onKeyDown={onKeyDown}
      onCancel={(e) => e.preventDefault()}
    >
      <HomeBackdrop />
      <div className="f-onboard__drag" aria-hidden />
      <WindowControls />
      <div className="f-onboard__stage">
        <Content step={step} view={view} shell={shell} />
      </div>
    </dialog>
  )
}
