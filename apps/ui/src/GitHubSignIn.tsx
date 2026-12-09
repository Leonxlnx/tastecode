/**
 * Signing the GitHub CLI in, from Settings' GitHub section or the pull requests page: gh's
 * own browser sign-in (the host's `signInGitHub`, `gh auth login --web`). Pressed, it asks
 * gh for a one-time code and shows it, a cell a character, with Copy and open GitHub (the
 * code goes on the clipboard and GitHub's device page opens in your browser), then waits,
 * with a running mark, while you type it there. Done, `onDone` reads who's signed in again.
 * Yolren never sees the token: gh keeps it.
 *
 * `look`: `row` is a sheet's tray row (Settings), `button` an ink button (a page's ask).
 * Either way the code unfolds in place under it. Styles: desktop.css (`.yl-ghsign`).
 */
import { useEffect, useRef, useState } from 'react'
import { openLink } from './chat/store'
import { signInGitHub, type SignInStep } from './connect'
import { CopyIcon, GitHubIcon, RunningIcon } from './icons'

export function GitHubSignIn({
  label: labelIn,
  look,
  onDone,
}: {
  label?: string
  look: 'row' | 'button'
  onDone?: () => void
}) {
  const label = labelIn ?? 'Sign in with GitHub'
  const [step, setStep] = useState<SignInStep | null>(null)
  const [copied, setCopied] = useState(false)
  const stop = useRef<(() => void) | null>(null)

  // Leaving the page cancels a sign-in that's still waiting.
  useEffect(() => () => stop.current?.(), [])

  const start = () => {
    stop.current?.()
    setCopied(false)
    stop.current = signInGitHub((next) => {
      setStep(next)
      if (next.step === 'done' || next.step === 'failed') stop.current = null
      if (next.step === 'done') onDone?.()
    })
  }

  const cancel = () => {
    stop.current?.()
    stop.current = null
    setStep(null)
  }

  const copyAndOpen = () => {
    if (!step?.code || !step.url) return
    void navigator.clipboard?.writeText(step.code).then(
      () => setCopied(true),
      () => {},
    )
    openLink(step.url)
  }

  const busy = step?.step === 'starting'
  const going = step?.step === 'code'

  return (
    <div className="yl-ghsign" data-look={look}>
      {!going &&
        (look === 'row' ? (
          <button className="yl-set__add" disabled={busy} onClick={start}>
            <span className="yl-set__icon">
              {busy ? <RunningIcon kind="chase" /> : <GitHubIcon />}
            </span>
            {busy ? 'Asking GitHub for a code…' : label}
          </button>
        ) : (
          <button className="yl-np__btn yl-ghsign__go" data-ink="" disabled={busy} onClick={start}>
            {busy ? <RunningIcon kind="chase" /> : <GitHubIcon size={14} />}
            {busy ? 'Asking GitHub…' : label}
          </button>
        ))}
      <div className="yl-acc" data-open={going || undefined} inert={!going}>
        <div className="yl-acc__inner">
          {step?.code && (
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
        </div>
      </div>
      {step?.step === 'failed' && (
        <p className="yl-ghsign__error" role="alert">
          {step.error || 'The sign-in didn’t finish.'} Try again for a new code.
        </p>
      )}
    </div>
  )
}
