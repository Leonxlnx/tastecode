import { useEffect, useRef, useState } from 'react'
import { openLink } from './chat/store'
import {
  cancelGitHubSignIn,
  forgetFinishedGitHubSignIn,
  startGitHubSignIn,
  useGitHubSignIn,
} from './connect'
import { CopyIcon, GitHubIcon, PlusIcon, RunningIcon } from './icons'
import { copyText } from './clipboard'
import { Fold } from './Fold'

export function GitHubSignIn({
  label: labelIn,
  look,
  more = false,
  onDone,
}: {
  label?: string
  /** Adds one to those there are: a plus, as every row that adds has. */
  more?: boolean
  look: 'row' | 'button'
  onDone?: () => void
}) {
  const label = labelIn ?? 'Sign in with GitHub'
  // TasteCode's: the sign-in lives in connect.ts, so leaving the page doesn't cancel it.
  const step = useGitHubSignIn()
  const [copied, setCopied] = useState(false)
  const seen = useRef(step)

  useEffect(() => {
    if (step === seen.current) return
    seen.current = step
    if (step?.step === 'done') onDone?.()
  }, [step, onDone])
  useEffect(() => () => forgetFinishedGitHubSignIn(), [])

  const start = () => {
    setCopied(false)
    startGitHubSignIn()
  }

  const cancel = () => cancelGitHubSignIn()

  const copyAndOpen = () => {
    if (!step?.code || !step.url) return
    void copyText(step.code).then(
      () => setCopied(true),
      () => {},
    )
    openLink(step.url)
  }

  const busy = step?.step === 'starting'
  const going = step?.step === 'code'

  return (
    <div className="yl-ghsign" data-look={look}>
      <Fold>
        {!going &&
          (look === 'row' ? (
            <button className="yl-set__add" disabled={busy} onClick={start}>
              <span className="yl-set__icon">
                {busy ? <RunningIcon kind="chase" /> : more ? <PlusIcon /> : <GitHubIcon />}
              </span>
              {busy ? 'Asking GitHub for a code…' : label}
            </button>
          ) : (
            <button
              className="yl-np__btn yl-ghsign__go"
              data-ink=""
              disabled={busy}
              onClick={start}
            >
              {busy ? <RunningIcon kind="chase" /> : <GitHubIcon size={14} />}
              {busy ? 'Asking GitHub…' : label}
            </button>
          ))}
      </Fold>
      <Fold>
        {going && step.code && (
          <div className="yl-ghsign__panel">
            <p className="yl-ghsign__lead">Type this code on GitHub’s page</p>
            <div className="yl-ghsign__code" aria-label={`Code ${step.code}`}>
              {[...step.code].map((char, at) =>
                char === '-' ? (
                  <span key={at} className="yl-ghsign__dash" aria-hidden />
                ) : (
                  <span key={at} className="yl-ghsign__cell" aria-hidden>
                    {char}
                  </span>
                ),
              )}
            </div>
            <div className="yl-ghsign__acts">
              <button className="yl-np__btn" data-ink="" onClick={copyAndOpen}>
                <CopyIcon size={14} />
                {copied ? 'Copied: paste it on GitHub' : 'Copy and open GitHub'}
              </button>
              <button className="yl-np__btn yl-ghsign__quiet yl-hov" onClick={cancel}>
                Cancel
              </button>
            </div>
            <p className="yl-ghsign__wait">
              <RunningIcon kind="chase" />
              Waiting for you to finish on github.com
            </p>
          </div>
        )}
      </Fold>
      <Fold>
        {step?.step === 'failed' && (
          <p className="yl-ghsign__error" role="alert">
            {step.error || 'The sign-in didn’t finish.'} Try again for a new code.
          </p>
        )}
      </Fold>
    </div>
  )
}
