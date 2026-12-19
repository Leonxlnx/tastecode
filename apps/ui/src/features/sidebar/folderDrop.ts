import { useRef, useState, type DragEvent } from 'react'
import { addDroppedFolders } from '../../workspace'

/**
 * Folders dropped from the system's file manager on the sidebar become projects.
 *
 * Which dropped items are folders is the desktop shell's to say (its preload's
 * `droppedFolderPaths` checks the disk in the trusted process). While the drag is still
 * over the sidebar nothing on the disk can be read, so the drop is offered whenever an item
 * might be a folder: one with no type. A drag of only typed files (a picture, a text file)
 * is refused there and then, with the system's no-drop cursor, rather than taken and lost.
 */

type Bridge = { droppedFolderPaths?: (files: File[]) => Promise<string[]> }

const bridge = (): Bridge | undefined => {
  const found: unknown = (globalThis as { harness?: unknown }).harness
  return typeof found === 'object' && found !== null ? (found as Bridge) : undefined
}

/** Whether this drag may carry a folder: files from the system, at least one without a type. */
export function mayCarryFolder(transfer: DataTransfer | null): boolean {
  if (!transfer || !Array.from(transfer.types).includes('Files')) return false
  if (typeof bridge()?.droppedFolderPaths !== 'function') return false
  const items = Array.from(transfer.items ?? [])
  // No list of items to read (an older engine): offered, and the shell sorts it out.
  if (items.length === 0) return true
  return items.some((item) => item.kind === 'file' && item.type === '')
}

/** The dropped folders' paths. Read in the drop event itself: the files go with it. */
export function droppedFolders(transfer: DataTransfer): Promise<string[]> {
  const read = bridge()?.droppedFolderPaths
  if (typeof read !== 'function') return Promise.resolve([])
  return read(Array.from(transfer.files)).catch(() => [])
}

/**
 * The sidebar's handlers for a dropped folder, and whether one is over it now. `onAdded`
 * gets the project the first folder became (or already was), once they are all added.
 */
export function useFolderDrop(onAdded: (project: string) => void) {
  const [over, setOver] = useState(false)
  const added = useRef(onAdded)
  added.current = onAdded

  const take = (e: DragEvent) => {
    if (!mayCarryFolder(e.dataTransfer)) return false
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    return true
  }

  return {
    over,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (take(e)) setOver(true)
      },
      onDragOver: (e: DragEvent) => {
        if (take(e) && !over) setOver(true)
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (e: DragEvent) => {
        setOver(false)
        if (!mayCarryFolder(e.dataTransfer)) return
        e.preventDefault()
        void droppedFolders(e.dataTransfer).then(async (folders) => {
          const project = await addDroppedFolders(folders)
          if (project !== undefined) added.current(project)
        })
      },
    },
  }
}
