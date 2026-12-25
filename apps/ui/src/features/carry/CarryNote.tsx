/** Over New chat's box: which chat it carries on, and the way out of it (carry.ts). */
import { useChats } from '../../chat/store'
import { startFresh } from './carry'
import '../../styles/features/carry.css'

export function CarryNote({ chat, onDone }: { chat: string; onDone: () => void }) {
  // Deleted meanwhile: nothing is left to carry on, and the server is told of none.
  const title = useChats().find((one) => one.id === chat)?.title
  if (title === undefined) return null
  return (
    <p className="yl-chat__note" role="status">
      <span className="f-carry__title">Carries on from “{title}”</span>
      <button
        type="button"
        className="yl-set__btn"
        onClick={() => {
          startFresh()
          onDone()
        }}
      >
        Start fresh
      </button>
    </p>
  )
}
