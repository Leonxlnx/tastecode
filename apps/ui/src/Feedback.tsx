/**
 * Send feedback: a sheet over the window, built as New project is (NewProject.tsx): the menus'
 * sheet, wider, hung at the top over a dimmed window, coming and going as every menu does.
 * The card leads with the message (a field that grows with it) beside the sheet's glyph, and
 * where it goes under it; then an email for a reply, what to attach as switch rows, and a row
 * that opens to the exact text that would be sent, paths and secrets already taken out by
 * TasteCode's server. The tray holds the kind as a chip (a `ChoiceMenu`), then Cancel and
 * Send, whose ink comes in once there's something to send. Sent, the card says so in place.
 *
 * Nothing leaves the computer until Send (the classic client's FeedbackDialog.tsx, same
 * rules): a new draft is a new send, a lost answer sends the same one again, a wait the
 * server names is counted down on the button. Escape (a menu first), Cancel or a press
 * outside closes it, and focus goes back where it was; a text not sent is there again when it
 * opens, together with one that was kept before it. State: features/feedback/feedback.ts.
 * Styles: styles/features/feedback.css.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FeedbackDraft, FeedbackKind } from '@yolren/contracts'
import { ChoiceMenu } from './ChoiceMenu'
import {
  FEEDBACK_MAX,
  closeFeedback,
  keepFeedback,
  keptFeedback,
  previewFeedback,
  resumeSend,
  sendFeedback,
  useFeedback,
  type FeedbackRequest,
  type Sent,
} from './features/feedback/feedback'
import { ChatIcon, RunningIcon } from './icons'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { PRODUCT_NAME } from './product'
import './styles/features/feedback.css'

const KINDS: { id: FeedbackKind; label: string; detail: string }[] = [
  { id: 'bug', label: 'Bug', detail: 'Something doesn’t work' },
  { id: 'idea', label: 'Idea', detail: 'Something it could do' },
  { id: 'question', label: 'Question', detail: 'Something you’d like to know' },
  { id: 'praise', label: 'Praise', detail: 'Something that works well' },
  { id: 'other', label: 'Other', detail: 'Anything else' },
]

/** Where a count starts showing. */
const COUNT_FROM = FEEDBACK_MAX - 500
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Typing rests this long before the preview is asked for again. */
const PREVIEW_MS = 300
/** As every menu: it fades out in 100ms, then it's taken away. */
const EXIT_MS = 100

const waitText = (ms: number) => {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  return seconds < 90 ? `Wait ${seconds} s` : `Wait ${Math.ceil(seconds / 60)} min`
}

/** The sheet, while one is open. Mounted once by the shell. */
export function FeedbackSheet() {
  const { request } = useFeedback()
  return request ? <Feedback key={request.id} request={request} /> : null
}

function Feedback({ request }: { request: FeedbackRequest }) {
  const { status } = useFeedback()
  const error = request.error
  // What was written and not sent, unless this opening brings its own words or error.
  const [held] = useState(() => (error || request.message ? undefined : keptFeedback()))
  const [kind, setKind] = useState<FeedbackKind>(error ? 'bug' : (held?.kind ?? 'other'))
  const [message, setMessage] = useState(request.message || held?.message || '')
  const [email, setEmail] = useState(held?.email ?? '')
  const [includeError, setIncludeError] = useState(error !== undefined)
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [showing, setShowing] = useState(false)
  const [preview, setPreview] = useState<{
    payload?: string
    redactions?: number
    error?: string
  }>()
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [failure, setFailure] = useState('')
  const [waitUntil, setWaitUntil] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [closing, setClosing] = useState(false)
  const [kindMenu, setKindMenu] = useState<{ fromKeys: boolean } | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const kindChip = useRef<HTMLButtonElement>(null)
  /** Where focus was: it goes back there. */
  const before = useRef<Element | null>(null)
  /** This draft's id: kept for a send whose answer was lost, new for a changed draft. */
  const submission = useRef<string | undefined>(held?.submission)

  const trimmed = email.trim()
  const draft: FeedbackDraft = {
    kind,
    message,
    ...(trimmed ? { email: trimmed } : {}),
    includeError,
    includeDiagnostics,
    from: request.from,
    ...(request.chat ? { chat: request.chat } : {}),
    ...(error ? { error } : {}),
  }
  const key = JSON.stringify(draft)

  // A new draft is a new send; the one it opened with is the one kept.
  const drafted = useRef(key)
  useEffect(() => {
    if (drafted.current === key) return
    drafted.current = key
    submission.current = undefined
  }, [key])

  // Closed without being sent, however it closed: what was written is kept.
  const unsent = useRef({ kind, message, email, sent })
  const keptAs = useRef(held)
  /** Send was pressed. */
  const tried = useRef(false)
  useEffect(() => {
    unsent.current = { kind, message, email, sent }
  })
  useEffect(
    () => () => {
      const { sent, ...draft } = unsent.current
      const id = submission.current
      // Closed with only the words it was opened with: a text kept before stays as it is.
      const untouched = draft.message === request.message && !tried.current
      if (!keptAs.current && untouched && keptFeedback()) return
      keptAs.current = keepFeedback(
        sent ? undefined : { ...draft, ...(id ? { submission: id } : {}) },
        keptAs.current,
      )
    },
    [request.message],
  )

  useEffect(() => {
    before.current = document.activeElement
    const timer = setTimeout(() => field.current?.focus({ preventScroll: true }), 20)
    return () => clearTimeout(timer)
  }, [])

  // The exact text, asked for again once typing rests, while it's shown.
  useEffect(() => {
    if (!showing) return
    let live = true
    const timer = setTimeout(() => {
      void previewFeedback(JSON.parse(key) as FeedbackDraft).then((answer) => {
        if (live) setPreview(answer)
      })
    }, PREVIEW_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key, showing])

  const until = Math.max(waitUntil, status.waitUntil ?? 0)
  const waiting = until > now
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [waiting])

  const close = () => {
    if (closing) return
    setClosing(true)
    setKindMenu(null)
    setTimeout(() => {
      closeFeedback()
      if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
    }, EXIT_MS)
  }

  // Escape closes it, but its own menu closes first (the menu sees to that).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || kindMenu) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const paused = status.reason === 'paused'
  /** This build can't send feedback (only `/feedback` opens the sheet then). */
  const off = status.known && !status.enabled && !paused
  const emailOk = trimmed === '' || EMAIL.test(trimmed)
  const something = message.trim() !== '' || (includeError && error !== undefined)
  const ready = something && emailOk && !sending && !waiting && !paused && !off

  const send = async () => {
    if (!ready) return
    submission.current ??= crypto.randomUUID()
    const id = submission.current
    tried.current = true
    setSending(true)
    setFailure('')
    answered(await sendFeedback(id, draft))
  }

  const answered = (answer: Sent) => {
    setSending(false)
    // Answered (either way): the next send of this draft is a new one. Lost: the same.
    if (!answer.lost) submission.current = undefined
    if (answer.ok) return setSent(true)
    setFailure(
      answer.failure === 'unreachable'
        ? `Couldn’t reach ${PRODUCT_NAME}’s local server. Your text is still here.`
        : (answer.message ?? 'It couldn’t be sent.'),
    )
    if (answer.waitUntil) {
      setNow(Date.now())
      setWaitUntil(answer.waitUntil)
    }
  }

  // Closed and opened again while it was being sent: it still is.
  useEffect(() => {
    if (!held?.submission) return
    const under = resumeSend(request.id)
    if (!under) return
    setSending(true)
    let live = true
    void under.then((answer) => {
      if (live) answered(answer)
    })
    return () => {
      live = false
    }
  }, [held, request.id])

  const the = KINDS.find((one) => one.id === kind)!
  const problem = paused
    ? 'Feedback is paused right now. Try again later.'
    : off
      ? status.reason === 'unavailable'
        ? 'The feedback inbox can’t be reached from this build.'
        : 'This build can’t send feedback.'
      : !emailOk
        ? 'Enter a full email address, or leave it empty.'
        : failure
  const verb = sending ? 'Sending…' : waiting ? waitText(until - now) : 'Send'

  return createPortal(
    <>
      <div
        className="yl-np__scrim"
        data-closing={closing || undefined}
        onPointerDown={() => {
          if (!kindMenu) close()
        }}
      />
      <div
        ref={sheet}
        className="yl-dd yl-np f-feedback"
        role="dialog"
        aria-modal
        aria-label="Send feedback"
        data-closing={closing || undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !sent) {
            e.preventDefault()
            void send()
          }
        }}
      >
        {sent ? (
          <div className="yl-dd__card yl-np__card">
            <div className="yl-np__id">
              <span className="yl-np__glyph f-feedback__glyph" aria-hidden>
                <CheckIcon />
              </span>
              <div className="yl-np__words">
                <span className="yl-np__title" role="status">
                  Sent
                </span>
                <span className="yl-np__where">
                  Thanks. It’s in the {PRODUCT_NAME} team’s inbox.
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="yl-dd__card yl-np__card">
            <div className="f-feedback__head">
              <span className="yl-np__glyph f-feedback__glyph" aria-hidden>
                <ChatIcon />
              </span>
              <div className="yl-np__words">
                <textarea
                  ref={field}
                  className="f-feedback__message"
                  value={message}
                  maxLength={FEEDBACK_MAX}
                  rows={3}
                  placeholder={
                    kind === 'bug' ? 'What happened? What did you expect?' : 'What’s on your mind?'
                  }
                  aria-label={error && includeError ? 'A note (optional)' : 'Message'}
                  onChange={(e) => {
                    setMessage(e.target.value)
                    setFailure('')
                  }}
                />
                <span className="yl-np__where">
                  Goes to the {PRODUCT_NAME} team’s inbox
                  {message.length >= COUNT_FROM && (
                    <span className="f-feedback__count">
                      {message.length.toLocaleString('en-US')} /{' '}
                      {FEEDBACK_MAX.toLocaleString('en-US')}
                    </span>
                  )}
                </span>
              </div>
            </div>

            <label className="yl-mp__search f-feedback__email">
              <input
                className="yl-mp__input"
                type="email"
                value={email}
                maxLength={254}
                placeholder="Email, only if you’d like a reply"
                aria-label="Email"
                aria-invalid={!emailOk || undefined}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>

            {error && (
              <button
                type="button"
                className="yl-dd__item yl-np__row f-feedback__row yl-hov"
                role="switch"
                aria-checked={includeError}
                onClick={() => setIncludeError(!includeError)}
              >
                <span className="yl-dd__label">Include the error</span>
                <span className="yl-dd__end">Paths and secrets taken out</span>
                <span className="yl-switch" data-on={includeError || undefined} aria-hidden />
              </button>
            )}
            <button
              type="button"
              className="yl-dd__item yl-np__row f-feedback__row yl-hov"
              role="switch"
              aria-checked={includeDiagnostics}
              onClick={() => setIncludeDiagnostics(!includeDiagnostics)}
            >
              <span className="yl-dd__label">Include app details</span>
              <span className="yl-dd__end">Version, system, agent and model</span>
              <span className="yl-switch" data-on={includeDiagnostics || undefined} aria-hidden />
            </button>
            <button
              type="button"
              className="yl-dd__item yl-np__row f-feedback__row yl-hov"
              aria-expanded={showing}
              onClick={() => setShowing(!showing)}
            >
              <span className="yl-dd__label">What will be sent</span>
              {showing && preview?.redactions ? (
                <span className="yl-dd__end">
                  {preview.redactions === 1
                    ? '1 path or secret taken out'
                    : `${preview.redactions} paths or secrets taken out`}
                </span>
              ) : null}
              <ChevronIcon className="yl-dd__chevron" />
            </button>
            <div className="yl-acc" data-open={showing || undefined} inert={!showing}>
              <div className="yl-acc__inner">
                <div className="f-feedback__payload">
                  {preview?.payload ? (
                    <pre tabIndex={0} aria-label="What will be sent">
                      {preview.payload}
                    </pre>
                  ) : (
                    <p>
                      {preview?.error
                        ? `It couldn’t be shown. ${preview.error}`
                        : something
                          ? 'Preparing it…'
                          : 'Nothing to send yet.'}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="yl-acc" data-open={problem ? '' : undefined}>
              <div className="yl-acc__inner">
                <p className="yl-np__error" role="alert">
                  {problem}
                </p>
              </div>
            </div>
          </div>
        )}

        <footer className="yl-np__foot">
          {sent ? (
            <>
              <span className="f-feedback__spacer" />
              <button type="button" className="yl-np__go" data-ready="" onClick={close}>
                Done
              </button>
            </>
          ) : (
            <>
              <button
                ref={kindChip}
                type="button"
                className="yl-chat__chip yl-np__kind"
                aria-label={`Kind: ${the.label}`}
                aria-haspopup="menu"
                aria-expanded={!!kindMenu}
                disabled={sending}
                onClick={(e) => setKindMenu(kindMenu ? null : { fromKeys: e.detail === 0 })}
              >
                <SwapText text={the.label} />
                <ChevronIcon size={12} className="yl-np__kind-chevron" />
              </button>
              <button type="button" className="yl-np__btn yl-np__cancel yl-hov" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="yl-np__go"
                data-ready={ready || sending || undefined}
                aria-disabled={!ready}
                aria-busy={sending || undefined}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={() => void send()}
              >
                {sending && <RunningIcon kind="chase" />}
                <SwapText text={verb} />
              </button>
            </>
          )}
        </footer>
      </div>

      <ChoiceMenu
        open={!!kindMenu}
        fromKeys={kindMenu?.fromKeys ?? false}
        anchor={kindChip}
        label="Kind"
        width={248}
        twoLine
        choices={KINDS.map((one) => ({
          id: one.id,
          label: one.label,
          detail: one.detail,
          icon: null,
        }))}
        value={kind}
        onPick={(id) => setKind(id as FeedbackKind)}
        onClose={(returnFocus) => {
          setKindMenu(null)
          if (returnFocus) kindChip.current?.focus({ preventScroll: true })
        }}
      />
    </>,
    document.querySelector('.nd') ?? document.body,
  )
}
