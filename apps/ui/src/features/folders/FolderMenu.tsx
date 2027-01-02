/**
 * The menus of the sidebar's folders, in the chat list's own menu sheet (ChoiceMenu.tsx): what a
 * right-click or the dots on a folder's row open, and where a folder or a project can be moved to.
 */
import type { RefObject } from 'react'
import type { ProjectFolder } from '@yolren/contracts'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { ListIcon, PencilIcon, TrashIcon } from '../../icons'
import { NewProjectIcon, ProjectIcon } from '../../pages/NavIcons'
import { colorClass } from '../../projectLook'
import { ContextIcon } from './ContextIcon'
import { contextOf, removeFolder, showContextOf, useFolders } from './folders'
import { FoldersIcon } from './FoldersIcon'
import { DEEPEST, fitsInto, foldersIn, hasRoomIn, inOrder, levelsOf, pathTo } from './tree'

type Hung = {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  point: { x: number; y: number } | null
  fromKeys: boolean
  iconMid?: number | undefined
  onClose: (returnFocus: boolean) => void
}

/** A folder as it looks: its own icon, or the stack every folder has. */
export const FolderGlyph = ({
  folder,
  size = 16,
}: {
  folder: Pick<ProjectFolder, 'icon' | 'color'>
  size?: number
}) =>
  folder.icon ? (
    <ProjectIcon id={folder.icon} size={size} className={colorClass(folder.color)} />
  ) : (
    <FoldersIcon size={size} className={colorClass(folder.color)} />
  )

/** From a folder row's left edge to the middle of its icon. */
const ROW_ICON = 10 + 8

export function FolderMenu({
  folder,
  onRename,
  onLook,
  onNewProject,
  onNew,
  onMoveTo,
  onMove,
  ...hung
}: Hung & {
  folder: ProjectFolder | undefined
  onRename: () => void
  onLook: () => void
  /** A new project inside of it. */
  onNewProject: () => void
  /** A new folder inside of it. */
  onNew: () => void
  /** Asks where it should go. */
  onMoveTo: () => void
  /** The list is about to change: its rows glide to where they go. */
  onMove: () => void
}) {
  const now = useFolders()
  const choices: Choice[] = folder
    ? [
        { id: 'project', label: 'New project inside…', icon: <NewProjectIcon /> },
        ...(hasRoomIn(now.folders, folder.id)
          ? [{ id: 'new', label: 'New folder inside', icon: <FoldersIcon /> }]
          : []),
        { id: 'rename', label: 'Rename', icon: <PencilIcon /> },
        { id: 'look', label: 'Icon and color…', icon: <FolderGlyph folder={folder} /> },
        ...(now.known ? [{ id: 'context', label: 'Context…', icon: <ContextIcon /> }] : []),
      ]
    : []
  const has = folder && contextOf(now, { folder: folder.id })
  const up = folder?.parent && pathTo(now.folders, folder.parent).at(-1)
  const filled =
    folder &&
    (foldersIn(now.folders, folder.id).length > 0 || Object.values(now.places).includes(folder.id))
  const detail = [
    filled
      ? `What is in it moves ${up ? `to ${up.name}` : 'to the top of the list'}. No project and no chat is deleted.`
      : 'It is empty.',
    ...(has ? ['Its context is deleted with it.'] : []),
  ].join(' ')
  return (
    <ChoiceMenu
      {...hung}
      iconMid={hung.iconMid ?? ROW_ICON}
      label="Folder"
      width={232}
      choices={choices}
      value=""
      actions={
        folder
          ? [
              {
                id: 'move',
                label: 'Move to folder…',
                icon: <FoldersIcon />,
                onSelect: onMoveTo,
              },
              {
                id: 'remove',
                label: 'Delete folder',
                icon: <TrashIcon />,
                confirm: { title: 'Delete this folder?', detail, verb: 'Delete' },
                onSelect: () => {
                  hung.onClose(false)
                  onMove()
                  removeFolder(folder.id)
                },
              },
            ]
          : []
      }
      onPick={(id) => {
        if (!folder) return
        if (id === 'project') onNewProject()
        else if (id === 'new') onNew()
        else if (id === 'rename') onRename()
        else if (id === 'look') onLook()
        else if (id === 'context') showContextOf({ folder: folder.id })
      }}
    />
  )
}

/** What is to be moved: a project, or a folder with everything in it. */
export type Moved = { project: string } | { folder: string }

/** Where it can go: the top of the list, each folder it fits into, and a new one. */
export function MoveMenu({
  moved,
  onPick,
  onNew,
  ...hung
}: Hung & {
  moved: Moved | null
  onPick: (into: string | null) => void
  onNew: () => void
}) {
  const now = useFolders()
  const at = !moved
    ? undefined
    : 'folder' in moved
      ? now.folders.find((one) => one.id === moved.folder)?.parent
      : now.places[moved.project]
  // It is made where the moved one is, with it inside: that is one level more.
  const levels = moved && ('folder' in moved ? levelsOf(now.folders, moved.folder) : 0)
  const roomForNew = levels !== null && pathTo(now.folders, at).length + 1 + levels <= DEEPEST
  const choices: Choice[] = moved
    ? [
        { id: '', label: 'Top of the list', icon: <ListIcon /> },
        ...inOrder(now.folders)
          .filter(({ folder }) =>
            'folder' in moved ? fitsInto(now.folders, moved.folder, folder.id) : true,
          )
          .map(({ folder }) => {
            const around = pathTo(now.folders, folder.parent).map((one) => one.name)
            return {
              id: folder.id,
              label: folder.name,
              icon: <FolderGlyph folder={folder} />,
              ...(around.length ? { detail: `in ${around.join(' / ')}` } : {}),
            }
          }),
      ]
    : []
  return (
    <ChoiceMenu
      {...hung}
      label="Move to"
      width={248}
      choices={choices}
      value={at ?? ''}
      actions={
        roomForNew
          ? [{ id: 'new', label: 'New folder', icon: <FoldersIcon />, onSelect: onNew }]
          : []
      }
      onPick={onPick}
    />
  )
}
