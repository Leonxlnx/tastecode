import { accountOf, nameOf, resets, tightest, useAgents, useNow } from '../agents'
import { WarningIcon } from '../icons'
import { PRODUCT_NAME } from '../product'
import { askSettings } from '../settingsAsk'
import { took } from './store'

export const CONTINUE = 'Continue where you left off.'

const limitName = (label: string | undefined) =>
  label ? (/limit/i.test(label) ? label : `${label} limit`).toLowerCase() : 'usage limit'

export function CutCard({
  ms,
  busy,
  onSay,
}: {
  ms: number
  busy: boolean
  onSay: (text: string) => void
}) {
  return (
    <section className="yl-wrap yl-resume" aria-label="Turn cut off">
      <div className="yl-wrap__card yl-resume__card">
        <p className="yl-resume__title">{PRODUCT_NAME} closed before this turn finished</p>
        <p className="yl-resume__line">
          {ms >= 1000 ? `It had worked for ${took(ms)}. ` : ''}The agent can pick up where it
          stopped.
        </p>
      </div>
      <div className="yl-wrap__tray">
        <span className="yl-wrap__ask yl-resume__ask">Its last steps may not have finished.</span>
        <button className="yl-set__btn" data-ink="" disabled={busy} onClick={() => onSay(CONTINUE)}>
          Continue
        </button>
      </div>
    </section>
  )
}

export function LimitCard({
  agent: agentId,
  account: chosen,
  busy,
  onSay,
}: {
  agent: string | undefined
  account: string | undefined
  busy: boolean
  onSay: (text: string) => void
}) {
  const { agents } = useAgents()
  const now = useNow()
  const agent = agents.find((one) => one.id === agentId)
  const account = agent ? accountOf(agent, chosen ?? agent.active) : undefined
  const full = account ? tightest(account) : undefined
  const out = account?.standing === 'held' || account?.standing === 'spent'
  const back = account?.until ?? full?.resetsAt
  const waiting = out && !!back && back > now
  const who = agent && account ? nameOf(agent, account) : (agent?.name ?? 'The agent')
  return (
    <section className="yl-wrap yl-limitc" aria-label="Limit reached">
      <div className="yl-wrap__card yl-limitc__card">
        <span className="yl-limitc__mark" aria-hidden>
          <WarningIcon size={16} />
        </span>
        <div className="yl-limitc__words">
          <p className="yl-resume__title">
            {who} reached its {limitName(full?.label)}
          </p>
          <p className="yl-resume__line">
            {waiting
              ? `${resets(back, now)}. `
              : out
                ? ''
                : 'It’s back now, so the turn can carry on. '}
            The turn stopped here, and nothing moved to another account.
          </p>
        </div>
      </div>
      <div className="yl-wrap__tray">
        <button className="yl-set__btn" onClick={() => askSettings('agents')}>
          Accounts
        </button>
        <span className="yl-files__gap" />
        <button
          className="yl-set__btn"
          data-ink=""
          disabled={busy || waiting}
          onClick={() => onSay(CONTINUE)}
        >
          {waiting ? 'Waiting for the reset' : 'Try again'}
        </button>
      </div>
    </section>
  )
}
