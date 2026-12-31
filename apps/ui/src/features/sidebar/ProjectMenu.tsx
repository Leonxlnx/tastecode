/**
 * A project's menu in the chat list (right-click on its row), for a project TasteCode's
 * server keeps: Pin or Unpin (pinned projects come first), Rename (in place, on the row),
 * its icon and colour (Yolren's grid, IconMenu.tsx), Schedules… (Settings › Schedules with
 * this project's alone, features/schedules), the folder in the person's code editor
 * (features/editors) and in the file manager, and on the tray Delete chats and Remove
 * from sidebar, each asking first in the menu. The classic sidebar's project menu, in the
 * chat list's own menu sheet (ChoiceMenu.tsx).
 */
import type { RefObject } from 'react'
import type { Place } from '@yolren/contracts'
import { deleteChat } from '../../chat/store'
import type { Chat } from '../../chats'
import { ChoiceMenu, type Action, type Choice } from '../../ChoiceMenu'
import { host, revealEntry } from '../../host'
import { HistoryIcon, PencilIcon, PinIcon, PlusIcon, TrashIcon } from '../../icons'
import { FolderOpenIcon, ProjectIcon } from '../../pages/NavIcons'
import { colorClass } from '../../projectLook'
import { REVEAL } from '../../system'
import { openInEditor, useEditors } from '../editors/editors'
import { EditorIcon } from '../editors/EditorIcon'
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
  onNewChat,
  onRename,
  onLook,
  onMove,
  onGone,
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
  /** From a pin, the project may have no separate row with its own + button. */
  onNewChat?: ((project: string) => void) | undefined
  onRename: () => void
  onLook: () => void
  /** The list is about to change: its rows glide to where they go. */
  onMove: () => void
  /** A chat left the list (its tab closes). */
  onGone: (id: string) => void
  onClose: (returnFocus: boolean) => void
}) {
  const [editor] = useEditors(open)
  const choices: Choice[] = place
    ? [
        ...(onNewChat ? [{ id: 'new', label: 'New chat in project', icon: <PlusIcon /> }] : []),
        {
          id: 'pin',
          label: (place.pinned ? 'Unpin' : 'Pin') + (onNewChat ? ' project' : ''),
          icon: <PinIcon pinned={place.pinned} />,
        },
        { id: 'rename', label: 'Rename', icon: <PencilIcon /> },
        {
          id: 'look',
          label: 'Icon and color…',
          icon: <ProjectIcon id={look.icon} className={colorClass(look.color)} />,
        },
        { id: 'schedules', label: 'Schedules…', icon: <HistoryIcon /> },
        ...(host.available && editor
          ? [{ id: 'editor', label: `Open in ${editor.name}`, icon: <EditorIcon /> }]
          : []),
        ...(host.available ? [{ id: 'reveal', label: REVEAL, icon: <FolderOpenIcon /> }] : []),
      ]
    : []

  const actions: Action[] = place
    ? [
        ...(chats.length > 0
          ? [
              {
                id: 'delete',
                label: 'Delete chats…',
                icon: <TrashIcon />,
                confirm: { detail: deleteChatsDetail(chats.length), verb: 'Delete' },
                onSelect: () => {
                  onClose(false)
                  onMove()
                  for (const chat of chats) {
                    deleteChat(chat.id)
                    onGone(chat.id)
                  }
                },
              },
            ]
          : []),
        {
          id: 'remove',
          label: 'Remove from sidebar…',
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
    if (id === 'new') onNewChat?.(place.path)
    else if (id === 'pin') {
      onMove()
      pinPlace(place.path, !place.pinned)
    } else if (id === 'rename') onRename()
    else if (id === 'look') onLook()
    // Settings › Schedules, with this project's schedules alone.
    else if (id === 'schedules') showSchedulesOf(place.path)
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
      iconMid={PROJECT_ICON}
      point={point}
      choices={choices}
      value=""
      actions={actions}
      onPick={pick}
      onClose={onClose}
    />
  )
}
