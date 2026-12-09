import { PRODUCT_NAME } from '../product'
import { took } from './store'

export const CONTINUE = 'Continue where you left off.'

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
