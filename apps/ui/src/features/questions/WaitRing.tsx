/**
 * A wait as a ring: how long one is set for (a clock's hour round, full for no limit), and in an
 * open question what is left of it. The one mark for this in the mode menu, the question and the
 * line it leaves in the chat.
 */
import '../../styles/features/questions.css'

const R = 5
const ROUND = 2 * Math.PI * R

export function WaitRing({ share, size = 14 }: { share: number; size?: number }) {
  const left = Math.min(1, Math.max(0, share))
  return (
    <svg className="f-wait-ring" width={size} height={size} viewBox="0 0 14 14" aria-hidden>
      <circle cx="7" cy="7" r={R} />
      {/* Round ends stand out of the arc by half its width: none is drawn of nothing. */}
      <circle
        cx="7"
        cy="7"
        r={R}
        data-arc=""
        data-none={left === 0 || undefined}
        strokeDasharray={ROUND}
        strokeDashoffset={ROUND * (1 - left)}
      />
    </svg>
  )
}
