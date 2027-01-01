/**
 * The project a chat belongs to, small and quiet under its name, on every row of the chat list that
 * doesn't stand under its project (ChatList.tsx): the pinned ones always, and all of them in
 * Activity, Timeline and All chats. It is a button of its own: pressed, it opens what one can do in
 * that project (WhereMenu.tsx), and the rest of the row opens the chat as ever.
 */
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { NoFolderIcon } from '../../icons'
import { ChevronIcon, ProjectIcon } from '../../pages/NavIcons'
import { NO_FOLDER, type Project } from '../../places'
import { colorClass } from '../../projectLook'
import '../../styles/features/side-lists.css'

/** From the line's left edge to the middle of its icon: its menus' icons stand under it. */
export const LINE_ICON = 4 + 6

type Look = { project: Project; icon?: string | undefined; color?: string | undefined }

/** Its icon and name, for the button and for the copy of a row that is dragged. */
export function ProjectName({ project, icon, color }: Look) {
  return (
    <>
      <span className="f-where__icon">
        {project === NO_FOLDER ? (
          <NoFolderIcon size={12} />
        ) : (
          <ProjectIcon size={12} className={colorClass(color)} {...(icon ? { id: icon } : {})} />
        )}
      </span>
      <span className="f-where__name">{project.name}</span>
    </>
  )
}

export function ProjectLine({
  gone,
  open,
  away,
  onPointerDown,
  onPress,
  onKeyDown,
  onMiddle,
  onMenu,
  ...look
}: Look & {
  /** Its folder is not there (moved or deleted). */
  gone: boolean
  /** Its menu is open. */
  open: boolean
  /** Several chats are being chosen: a press there is for the row. */
  away: boolean
  /** The row can be dragged by it, too. */
  onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void
  onPress: (e: MouseEvent<HTMLButtonElement>) => void
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void
  onMiddle: () => void
  onMenu: (e: MouseEvent<HTMLButtonElement>) => void
}) {
  const { project } = look
  const none = project === NO_FOLDER
  return (
    <button
      className="f-where yl-hov"
      aria-label={none ? project.name : `Project: ${project.name}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      inert={away}
      // Where it is: two folders can have the same name, and a long one is cut.
      title={none ? undefined : gone ? `${project.path} is gone (moved or deleted)` : project.path}
      onPointerDown={onPointerDown}
      onClick={onPress}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button === 1) onMiddle()
      }}
      onContextMenu={onMenu}
    >
      <ProjectName {...look} />
      <ChevronIcon size={10} className="f-where__chevron" />
    </button>
  )
}
