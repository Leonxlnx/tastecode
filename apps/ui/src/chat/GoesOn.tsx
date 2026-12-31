/**
 * What a chat's agent goes on with outside its turn, at the column's end while the chat rests:
 * one line for the helpers and background tasks that still run, which opens the panel's list of
 * them, and says first when one of them waits for you; and a card for work that was lost (the app closed, the agent's process ended), with
 * Continue, as a turn cut off has.
 */
import { useEffect, useState } from 'react'
import type { ChatItem, ChatSummary } from '@yolren/contracts'
import { runningLook } from '../chats'
import { askPanel } from '../features/links/open'
import { RunningIcon, TasksIcon, WaitingIcon } from '../icons'
import { asksWords, goesOnWords, helpersAsking, lostNames, lostWords } from './background-words'
import { CONTINUE } from './resume'
import { took } from './store'

/** How long it has run; its own component, so its seconds draw nothing else. */
function Ran({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="yl-now__time">{took(Math.max(0, now - since))}</span>
}

export function GoesOn({
  chat,
  items,
  onSay,
}: {
  chat: ChatSummary
  items: ChatItem[]
  onSay: (text: string) => void
}) {
  if (chat.state === 'running' || chat.state === 'waiting' || chat.goesOnSoon) return null
  const { background, lost } = chat
  const asking = helpersAsking(chat)
  // A turn cut off with the app has a card with Continue of its own, and the agent is told of
  // the lost work with that too.
  const cut = lost && items.findLast((item) => item.kind === 'turn')?.cut
  return (
    <>
      {lost && !cut && (
        <section className="yl-wrap yl-resume" aria-label="Background work lost">
          <div className="yl-wrap__card yl-resume__card">
            <p className="yl-resume__title">{lostWords(lost.count)}</p>
            <p className="yl-resume__line">{lostNames(lost)}</p>
          </div>
          <div className="yl-wrap__tray">
            <span className="yl-wrap__ask yl-resume__ask">
              The agent can check what is missing and go on.
            </span>
            <button className="yl-set__btn" data-ink="" onClick={() => onSay(CONTINUE)}>
              Continue
            </button>
          </div>
        </section>
      )}
      {background && (
        <div className="yl-thread__now">
          <button
            className="yl-now yl-now--rest"
            onClick={() => askPanel({ tool: background.agents > 0 ? 'helpers' : 'tasks' })}
          >
            <span className="yl-now__mark">
              {asking > 0 ? (
                <WaitingIcon />
              ) : background.busy ? (
                <RunningIcon {...runningLook(chat.id)} />
              ) : (
                <TasksIcon size={14} />
              )}
            </span>
            <span className="yl-now__doing">
              {asking > 0 ? asksWords(asking) : goesOnWords(background)}
            </span>
            <Ran since={background.since} />
          </button>
        </div>
      )}
    </>
  )
}
