import { useState } from 'react'
import { refreshAgents } from '../agents'
import { RefreshIcon } from '../icons'
import { Tip } from '../Tip'

/** Reads the limits again. The answers come in one by one where they stand, so the press itself is
    answered by one turn. */
export function LimitsAgain() {
  const [turns, setTurns] = useState(0)
  return (
    <button
      className="yl-tool"
      aria-label="Read limits again"
      onClick={() => {
        setTurns(turns + 1)
        refreshAgents()
      }}
    >
      <span className="yl-spin" key={turns} data-run={turns > 0 || undefined}>
        <RefreshIcon />
      </span>
      <Tip label="Read limits again" end />
    </button>
  )
}
