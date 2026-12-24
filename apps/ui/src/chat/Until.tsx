/**
 * Working until a command passes (`/until pnpm test`, the engine's `chat.setUntil`): over the
 * box, as the goal's card is, the command, which round it is and what happens now, with a Stop.
 * How it ended is said in the chat.
 */
import type { ChatUntil } from '@yolren/contracts'
import { Clock } from '../features/subagents/parts'
import { host } from '../host'
import { Close } from '../OverCards'
import '../styles/features/until.css'

/** `/until <command>` starts it, `/until stop` ends it. */
export function workUntil(chat: string, words: string) {
  if (/^(?:stop|off|clear)$/i.test(words.trim())) return stopUntil(chat)
  host.send({ type: 'chat.setUntil', chat, command: words })
}

export const stopUntil = (chat: string) => host.send({ type: 'chat.stopUntil', chat })

export function UntilCard({ until, onStop }: { until: ChatUntil; onStop: () => void }) {
  const { command, round, rounds, phase, since } = until
  return (
    <div className="yl-over" role="note" aria-label="Working until a command passes">
      <div className="yl-over__card">
        <div className="yl-over__head">
          <span className="yl-over__target" aria-hidden />
          <span className="yl-over__label">Until this passes</span>
          <Close onClose={onStop} label="Stop working until it passes" />
        </div>
        <p className="yl-over__goal f-until__command">{command}</p>
      </div>
      <div className="yl-over__tray" role="status">
        <span>{round === 0 ? `Up to ${rounds} rounds` : `Round ${round} of ${rounds}`}</span>
        <span>
          {phase === 'checking' ? (
            <>
              Running it now · <Clock since={since} />
            </>
          ) : phase === 'paused' ? (
            'Goes on after your next message'
          ) : (
            'Runs when the agent has finished'
          )}
        </span>
      </div>
    </div>
  )
}
