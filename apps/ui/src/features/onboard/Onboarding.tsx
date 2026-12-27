/**
 * The first start, on New chat's own page in small: a word between the braces, and the chat box
 * under it, which for once asks the person. The answers are rows as in the app's menus, and Send
 * says what it does and goes on. On a Mac it is a window of its own on Liquid Glass
 * (SetupWindow.tsx, apps/desktop/src/setup-window.ts); elsewhere it takes the app's page (Welcome.tsx).
 *
 * From step to step the box stays as it is, and Send under the pointer: the braces open for the
 * next word, one question goes and the next one comes from the side the person is going to.
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { SendIcon } from '../../icons'
import { ChevronIcon } from '../../pages/NavIcons'
import { reducedMotion } from '../../pages/motion'
import { PRODUCT_NAME } from '../../product'
import { WindowControls } from '../../WindowControls'
import { useTint, wornBy } from '../agentset/tint'
import { BracesFace } from '../home/BracesFace'
import { useAgentsStep } from './AgentsStep'
import { useChatsFound, useChatsStep } from './ChatsStep'
import { useLookStep, useNotifyStep } from './QuestionSteps'
import {
  finishOnboard,
  goToStep,
  stepFrom,
  STEPS,
  useOnboardKept,
  type Kept,
  type Step,
} from './state'
import type { StepMoves, StepView } from './view'
import '../../styles/features/home.css'
import '../../styles/features/onboard.css'

/** As long as the step that goes takes to be gone, and the page to clear at the end (onboard.css). */
const GONE_MS = 130
const CLEAR_MS = 220

const isStep = (kept: Kept): kept is Step => (STEPS as readonly unknown[]).includes(kept)

function useViews(moves: StepMoves): Record<Step, StepView> {
  return {
    welcome: {
      word: PRODUCT_NAME,
      asks: 'All your coding agents in one place.',
      body: <p className="f-onboard__then">Let’s connect them and set up a few basics.</p>,
      go: { label: 'Get started', run: moves.next },
    },
    agents: useAgentsStep(moves),
    look: useLookStep(moves),
    notify: useNotifyStep(moves),
    chats: useChatsStep(moves),
  }
}

/** What stands in the box follows its height, once it has one to come from. */
function useFollow(step: Step) {
  const stage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = stage.current
    const now = box?.querySelector<HTMLElement>('.f-onboard__step:not([data-out])')
    if (!box || !now) return
    const follow = () => (box.style.height = `${now.offsetHeight}px`)
    follow()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(follow)
    watch.observe(now)
    return () => watch.disconnect()
  }, [step])
  return stage
}

/** Send is as wide as its words, and the notch it stands in with it. */
function useWide(words: string) {
  const ruler = useRef<HTMLSpanElement>(null)
  const [wide, setWide] = useState<number>()
  useLayoutEffect(() => {
    if (ruler.current) setWide(Math.ceil(ruler.current.getBoundingClientRect().width))
  }, [words])
  return [ruler, wide] as const
}

/** Send's words: the old ones are gone, inside the button, before the new ones are there. */
function GoWords({ text }: { text: string }) {
  const [{ now, was }, swap] = useState({ now: text, was: '' })
  if (text !== now) swap({ now: text, was: now })
  return (
    <>
      {was && (
        <span key={was} className="f-onboard__said" data-out="">
          {was}
        </span>
      )}
      <span key={now} className="f-onboard__said" data-came={was ? '' : undefined}>
        {now}
      </span>
    </>
  )
}

export function Onboarding({
  own = false,
  onGone,
}: {
  /** It has a window of its own. */
  own?: boolean
  /** Finished or skipped, and nothing of it to be seen any more. */
  onGone?: () => void
}) {
  const kept = useOnboardKept()
  const titleId = useId()
  const sheet = useRef<HTMLDialogElement>(null)
  const found = useChatsFound()
  const tint = wornBy(undefined, useTint())

  // The step that is up, and the one that goes as it comes.
  const [{ now, out, way }, turn] = useState<{ now: Step; out: Step | null; way: 1 | -1 }>(() => ({
    now: isStep(kept) ? kept : 'welcome',
    out: null,
    way: 1,
  }))
  if (isStep(kept) && kept !== now)
    turn({ now: kept, out: now, way: STEPS.indexOf(kept) > STEPS.indexOf(now) ? 1 : -1 })
  useEffect(() => {
    if (!out) return
    const gone = setTimeout(() => turn((was) => ({ ...was, out: null })), GONE_MS)
    return () => clearTimeout(gone)
  }, [out, now])

  // A step with nothing to ask is left out; the one that is up never goes from under the person.
  const steps = STEPS.filter((step) => step !== 'chats' || found || now === 'chats')
  const at = steps.indexOf(now)
  const [leaving, setLeaving] = useState(false)
  const finish = () => {
    if (leaving) return
    setLeaving(true)
    setTimeout(
      () => {
        finishOnboard()
        onGone?.()
      },
      reducedMotion() ? 0 : CLEAR_MS,
    )
  }
  const next = () => {
    const to = stepFrom(now, 1, steps)
    if (to) goToStep(to)
    else finish()
  }
  const back = stepFrom(now, -1, steps)
  const views = useViews({ next, at: now, last: now === steps.at(-1) })
  const { go } = views[now]
  const [ruler, wide] = useWide(go.label)
  /** The one that goes is still drawn while it does. */
  const both = out && out !== now ? [out, now] : [now]
  const stage = useFollow(now)

  // Everything else in the window waits behind it.
  useLayoutEffect(() => {
    const behind = [...(sheet.current?.parentElement?.children ?? [])].filter(
      (one) => one !== sheet.current && !one.hasAttribute('inert'),
    )
    for (const one of behind) one.setAttribute('inert', '')
    return () => {
      for (const one of behind) one.removeAttribute('inert')
    }
  }, [])

  // The keyboard goes on from the answer that stands, else from Send.
  useEffect(() => {
    const from = sheet.current?.querySelector<HTMLElement>(
      '.f-onboard__step:not([data-out]) [aria-checked="true"]',
    )
    ;(from ?? sheet.current?.querySelector<HTMLElement>('.yl-chat__send'))?.focus({
      preventScroll: true,
      focusVisible: false,
    } as FocusOptions)
  }, [now])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing || go.disabled) return
    const on = e.target as HTMLElement
    // A button does what it says; one that is only chosen, or none, leaves Enter to Send.
    if (on.closest('button:not([role="radio"]), a, input, textarea')) return
    e.preventDefault()
    go.run()
  }

  const one = (step: Step, gone: boolean) => (
    <div
      key={step}
      className="f-onboard__step"
      data-step={step}
      data-out={gone || undefined}
      inert={gone}
    >
      <p className="f-onboard__asks" id={gone ? undefined : titleId}>
        {views[step].asks}
      </p>
      {views[step].body}
    </div>
  )

  return (
    <dialog
      ref={sheet}
      open
      className="f-onboard"
      data-own={own || undefined}
      data-leaving={leaving || undefined}
      data-tint={tint}
      aria-labelledby={titleId}
      inert={leaving}
      onKeyDown={onKeyDown}
      // Escape closes nothing here: every step says itself how to go past it.
      onCancel={(e) => e.preventDefault()}
    >
      <button
        className="yl-chat__chip f-onboard__skip"
        data-on={now !== steps.at(-1) || undefined}
        inert={now === steps.at(-1)}
        onClick={finish}
      >
        Skip setup
      </button>
      <div className="f-onboard__page" data-step={now}>
        <span
          className="f-onboard__dots"
          data-on={at > 0 || undefined}
          role="img"
          aria-label={at > 0 ? `Step ${at} of ${steps.length - 1}` : undefined}
          aria-hidden={at === 0}
        >
          {steps.slice(1).map((step, i) => (
            <i key={step} data-is={i === at - 1 ? 'here' : i < at - 1 ? 'done' : undefined} />
          ))}
        </span>
        <h1 className="f-onboard__face" aria-label={views[now].word}>
          <BracesFace phrases={STEPS.map((step) => views[step].word)} at={STEPS.indexOf(now)} />
        </h1>
        <div
          className="yl-chat f-onboard__box"
          style={wide ? ({ '--f-go': `${wide}px` } as CSSProperties) : undefined}
        >
          <div className="yl-chat__card">
            <span className="yl-chat__paper" aria-hidden />
            <div ref={stage} className="f-onboard__stage" style={{ '--way': way } as CSSProperties}>
              {both.map((step) => one(step, step !== now))}
            </div>
            <button
              type="button"
              className="yl-chat__send f-onboard__go"
              aria-label={go.label}
              disabled={go.disabled}
              onClick={go.run}
            >
              <GoWords text={go.label} />
              <SendIcon />
            </button>
            <span ref={ruler} className="f-onboard__go f-onboard__ruler" aria-hidden>
              {go.label}
              <SendIcon />
            </span>
          </div>
          <div className="yl-chat__tray">
            <button
              className="yl-chat__chip yl-chat__btn f-onboard__back"
              data-on={back !== null || undefined}
              inert={back === null}
              onClick={() => back && goToStep(back)}
            >
              <ChevronIcon />
              Back
            </button>
            {both.map((step) => {
              const past = views[step].pass
              return (
                past && (
                  <button
                    key={step}
                    className="yl-chat__chip yl-chat__btn f-onboard__pass"
                    data-out={step !== now || undefined}
                    inert={step !== now}
                    onClick={past.run}
                  >
                    {past.label}
                  </button>
                )
              )
            })}
          </div>
        </div>
      </div>
      {!own && <WindowControls />}
    </dialog>
  )
}
