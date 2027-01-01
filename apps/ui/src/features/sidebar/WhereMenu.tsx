/**
 * What opens from the project under a chat's name (ProjectLine.tsx): a new chat in that project,
 * its other chats (the latest few), and the way to its folder and to everything else its own menu
 * has (ProjectMenu.tsx), which takes this one's place.
 */
import type { RefObject } from 'react'
import type { Place } from '@yolren/contracts'
import { ChoiceMenu, type Action, type Choice } from '../../ChoiceMenu'
import { host, revealEntry } from '../../host'
import { PlusIcon } from '../../icons'
import { DotsIcon, FolderOpenIcon } from '../../pages/NavIcons'
import { NO_FOLDER, type Project } from '../../places'
import { REVEAL } from '../../system'
import { openInEditor, useEditors } from '../editors/editors'
import { EditorIcon } from '../editors/EditorIcon'
import { LINE_ICON } from './ProjectLine'

/** How many of its other chats it lists. */
export const OTHERS = 5

const NEW = 'new'
const CHAT = 'chat:'

export function WhereMenu({
  open,
  project,
  place,
  others,
  selected,
  anchor,
  fromKeys,
  onNew,
  onOpen,
  onMore,
  onClose,
}: {
  open: boolean
  project: Project | undefined
  /** The same, as the server keeps it (none: No folder, or an example). */
  place: Place | undefined
  /** Its other chats, the latest first, by their ids. */
  others: Choice[]
  /** The chat that is up. */
  selected: string | null
  anchor: RefObject<HTMLElement | null>
  fromKeys: boolean
  onNew: (project: string) => void
  onOpen: (chat: string) => void
  /** The project's own menu, in place of this one. */
  onMore: () => void
  onClose: (returnFocus: boolean) => void
}) {
  const [editor] = useEditors(open)
  const choices: Choice[] = project
    ? [
        {
          id: NEW,
          label:
            project === NO_FOLDER ? 'New chat without a project' : `New chat in ${project.name}`,
          icon: <PlusIcon />,
        },
        ...others.map((chat) => ({ ...chat, id: CHAT + chat.id, group: 'Other chats' })),
      ]
    : []
  const actions: Action[] = place
    ? [
        ...(host.available && editor
          ? [
              {
                id: 'editor',
                label: `Open in ${editor.name}`,
                icon: <EditorIcon editor={editor} />,
                onSelect: () => void openInEditor({ root: place.path }),
              },
            ]
          : []),
        ...(host.available
          ? [
              {
                id: 'reveal',
                label: REVEAL,
                icon: <FolderOpenIcon />,
                onSelect: () => revealEntry(place.path),
              },
            ]
          : []),
        { id: 'more', label: 'Project options…', icon: <DotsIcon />, onSelect: onMore },
      ]
    : []
  return (
    <ChoiceMenu
      open={open}
      fromKeys={fromKeys}
      anchor={anchor}
      label={project?.name ?? 'Project'}
      width={264}
      iconMid={LINE_ICON}
      choices={choices}
      value={selected ? CHAT + selected : ''}
      actions={actions}
      onPick={(id) => {
        if (!project) return
        if (id === NEW) onNew(project.id)
        else onOpen(id.slice(CHAT.length))
      }}
      onClose={onClose}
    />
  )
}
