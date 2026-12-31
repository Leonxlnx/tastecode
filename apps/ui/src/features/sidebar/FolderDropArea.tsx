import { useState } from 'react'
import { FolderOpenIcon } from '../../pages/NavIcons'
import { dropWords, type FolderDrag } from './folderDrop'
import '../../styles/features/folder-drop.css'

/**
 * Where dragged folders would be opened, and what a drop does: a line around the sidebar or the
 * page, whichever they are over, with the words in it. It takes no pointer and moves nothing under
 * it. Over the chat box the line is the box's own (`data-drop`), and only the words stay.
 */
export function FolderDropArea({ over }: { over: FolderDrag | null }) {
  // What it said last stays while it fades.
  const [last, setLast] = useState(over)
  if (over && over !== last) setLast(over)
  if (!last) return null
  return (
    <div
      className="f-drop"
      data-on={over ? '' : undefined}
      data-side={last.side || undefined}
      data-attach={last.attach || undefined}
      aria-hidden
    >
      <div className="f-drop__words">
        <FolderOpenIcon />
        <span>{dropWords(last)}</span>
        {last.box && !last.side && !last.attach && (
          <span className="f-drop__more">or attach on the chat box</span>
        )}
      </div>
    </div>
  )
}
