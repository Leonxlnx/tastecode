/**
 * A project's menu in the chat list (right-click on its row), for a project TasteCode's
 * server keeps: Pin or Unpin (pinned projects come first), Rename (in place, on the row),
 * its icon and colour (Yolren's grid, IconMenu.tsx), Schedules… (Settings › Schedules with
 * this project's alone, features/schedules), Memory (Settings › Memory at this project,
 * features/memories), the folder in the person's code editor
 * (features/editors) and in the file manager, and on the tray Delete chats and Remove
 * from sidebar, each asking first in the menu. The classic sidebar's project menu, in the
 * chat list's own menu sheet (ChoiceMenu.tsx).
 */
import type { RefObject } from 'react'
import type { Place } from '@yolren/contracts'
import type { Chat } from '../../chats'
import { ChoiceMenu, type Action, type Choice } from '../../ChoiceMenu'
import { host, revealEntry } from '../../host'
import { CheckDiscIcon, HistoryIcon, PencilIcon, PinIcon, TrashIcon } from '../../icons'
import { FolderOpenIcon, ProjectIcon } from '../../pages/NavIcons'
import { colorClass } from '../../projectLook'
import { REVEAL } from '../../system'
import { openInEditor, useEditors } from '../editors/editors'
import { EditorIcon } from '../editors/EditorIcon'
import { ContextIcon } from '../folders/ContextIcon'
import { showContextOf, useFolders } from '../folders/folders'
import { FoldersIcon } from '../folders/FoldersIcon'
import { MemoryIcon } from '../memories/MemoryIcon'
import { showMemoryOf, useMemoryOffered } from '../memories/memories'
import { showSchedulesOf } from '../schedules/schedules'
import { RemoveFolderIcon } from './icons'
import { pinPlace, removePlace } from './store'
import { deleteChatsDetail, removeDetail } from './words'

/** From a project row's left edge to the middle of its icon: the menu's icons under it. */
const PROJECT_ICON = 10 + 8

export function ProjectMenu({
  open,
  place,
  chats,
  look,
  anchor,
  point,
  fromKeys,
  iconMid = PROJECT_ICON,
  onRename,
  onLook,
  onMove,
  onChoose,
  onDelete,
  onGone,
  onFolder,
  onClose,
}: {
  open: boolean
  /** The project, as the server keeps it. */
  place: Place | undefined
  /** Its chats (the archived ones too). */
  chats: Chat[]
  /** The icon and colour it wears. */
  look: { icon?: string | undefined; color?: string | undefined }
  anchor: RefObject<HTMLElement | null>
  point: { x: number; y: number } | null
  fromKeys: boolean
  /** From the anchor's left edge to the middle of its icon, where that is no project's row. */
  iconMid?: number | undefined
  onRename: () => void
  onLook: () => void
  /** The list is about to change: its rows glide to where they go. */
  onMove: () => void
  /** Several of its chats are about to be chosen. */
  onChoose: () => void
  /** Deletes these chats, with one Undo for all of them. */
  onDelete: (ids: string[]) => void
  /** A chat left the list (its tab closes). */
  onGone: (id: string) => void
  /** Asks which folder of the sidebar it should go into. */
  /** Asks for the folder it should go to; none where the list shows no folders. */
  onFolder: (() => void) | undefined
  onClose: (returnFocus: boolean) => void
}) {
  const [editor] = useEditors(open)
  const memory = useMemoryOffered()
  // Not before both are read: a sheet opened on nothing would be saved over what there is.
  const { available, known } = useFolders()
  const filed = available && known
  const choices: Choice[] = place
    ? [
        {
          id: 'pin',
          label: place.pinned ? 'Unpin' : 'Pin',
          icon: <PinIcon pinned={place.pinned} />,
        },
        { id: 'rename', label: 'Rename', icon: <PencilIcon /> },
        {
          id: 'look',
          label: 'Icon and color…',
          icon: <ProjectIcon id={look.icon} className={colorClass(look.color)} />,
        },
        ...(chats.length > 1
          ? [{ id: 'choose', label: 'Select chats', icon: <CheckDiscIcon size={14} /> }]
          : []),
        { id: 'schedules', label: 'Schedules…', icon: <HistoryIcon /> },
        ...(filed ? [{ id: 'context', label: 'Context…', icon: <ContextIcon /> }] : []),
        ...(memory ? [{ id: 'memory', label: 'Memory', icon: <MemoryIcon /> }] : []),
        ...(host.available && editor
          ? [
              {
                id: 'editor',
                label: `Open in ${editor.name}`,
                icon: <EditorIcon editor={editor} />,
              },
            ]
          : []),
        ...(host.available ? [{ id: 'reveal', label: REVEAL, icon: <FolderOpenIcon /> }] : []),
      ]
    : []

  const actions: Action[] = place
    ? [
        ...(filed && onFolder
          ? [
              {
                id: 'folder',
                label: 'Move to folder…',
                icon: <FoldersIcon />,
                onSelect: onFolder,
              },
            ]
          : []),
        ...(chats.length > 0
          ? [
              {
                id: 'delete',
                label: 'Delete chats',
                icon: <TrashIcon />,
                confirm: { detail: deleteChatsDetail(chats.length), verb: 'Delete' },
                onSelect: () => {
                  onClose(false)
                  onDelete(chats.map((chat) => chat.id))
                },
              },
            ]
          : []),
        {
          id: 'remove',
          label: 'Remove from sidebar',
          icon: <RemoveFolderIcon />,
          confirm: {
            title: 'Remove from sidebar?',
            detail: removeDetail(chats),
            verb: 'Remove',
          },
          onSelect: () => {
            onClose(false)
            onMove()
            removePlace(place.path)
            // Its chats leave the list with it (they come back with the folder).
            for (const chat of chats) onGone(chat.id)
          },
        },
      ]
    : []

  const pick = (id: string) => {
    if (!place) return
    if (id === 'pin') {
      onMove()
      pinPlace(place.path, !place.pinned)
    } else if (id === 'rename') onRename()
    else if (id === 'look') onLook()
    else if (id === 'choose') onChoose()
    // Settings › Schedules, with this project's schedules alone.
    else if (id === 'schedules') showSchedulesOf(place.path)
    // Settings › Memory, at this project.
    else if (id === 'memory') showMemoryOf(place.path)
    else if (id === 'context') showContextOf({ project: place.path })
    else if (id === 'editor') void openInEditor({ root: place.path })
    else if (id === 'reveal') revealEntry(place.path)
  }

  return (
    <ChoiceMenu
      open={open}
      fromKeys={fromKeys}
      anchor={anchor}
      label="Project"
      width={232}
      iconMid={iconMid}
      point={point}
      choices={choices}
      value=""
      actions={actions}
      onPick={pick}
      onClose={onClose}
    />
  )
}
