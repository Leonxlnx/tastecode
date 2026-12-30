/**
 * A sign-in that is under way (Settings › Agents): what to do now, in one line, the code its page
 * asks for, and the page again. The tool that signs in runs in a terminal of its own; that is
 * behind Details, and comes up by itself when the tool asks something only it can say.
 */
import { lazy, Suspense, useEffect, useState } from 'react'
import type { Agent, AgentAccount } from '@yolren/contracts'
import { cancelSignIn } from '../agents'
import { CopyCode } from '../CopyCode'
import { Fold } from '../Fold'
import { RunningIcon } from '../icons'
import { cursorLine, isQuestion } from './asking'

/** Loaded only while one runs: it brings the terminal. */
const SignInScreen = lazy(() => import('./SignInScreen'))
/** The terminal's place while it loads, as high as it will be (its 12 lines). */
const ROOM = <div className="f-agentset-signin" style={{ minHeight: 242 }} />

/** A tool that has shown neither a page nor a code by then is asking something. */
const ASKS_MS = 4000

const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

export function SigningIn({ agent, account }: { agent: Agent; account: AgentAccount }) {
  const terminal = account.signInTerminal
  const { url, code } = terminal ?? {}
  const [details, setDetails] = useState<boolean | null>(null)
  const [asks, setAsks] = useState(false)
  const [question, setQuestion] = useState('')
  const line = terminal ? cursorLine(terminal.output) : ''
  // It still stands while its answer is typed.
  const stands = !!question && line.startsWith(question)
  if (!stands && isQuestion(line)) setQuestion(line.trimEnd())
  // A page can end in a code to paste back here, too.
  const waits = !!terminal && ((!url && !code) || stands)
  useEffect(() => {
    if (!waits) return setAsks(false)
    const timer = setTimeout(() => setAsks(true), ASKS_MS)
    return () => clearTimeout(timer)
  }, [waits])
  const open = details ?? asks
  return (
    <>
      <div className="f-acc-in" role="status">
        <RunningIcon kind="chase" />
        <span className="yl-set__words">
          <span className="yl-set__label">
            {asks ? `${agent.name} asks something` : 'Finish signing in in your browser'}
          </span>
          <span className="yl-set__about">
            {!asks
              ? 'This page goes on by itself once you are done.'
              : url
                ? 'Sign in on its page, then answer below.'
                : 'Answer it below.'}
          </span>
        </span>
        <button className="yl-set__btn" onClick={() => cancelSignIn(agent.id, account.id)}>
          Cancel
        </button>
        {terminal && (
          <span className="f-acc-in__more">
            {code && <CopyCode code={code} className="f-acc-code" />}
            {url && (
              <button className="yl-set__btn" onClick={() => openPage(url)}>
                Open the page again
              </button>
            )}
            <button className="yl-set__btn" aria-expanded={open} onClick={() => setDetails(!open)}>
              {open ? 'Hide details' : 'Details'}
            </button>
          </span>
        )}
      </div>
      <Fold>
        {open && terminal && (
          <Suspense fallback={ROOM}>
            <SignInScreen
              agent={agent.id}
              account={account.id}
              terminal={{ output: terminal.output, offset: terminal.offset }}
            />
          </Suspense>
        )}
      </Fold>
    </>
  )
}
