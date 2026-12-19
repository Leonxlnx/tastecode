// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const added = vi.hoisted(() => ({ paths: [] as string[][] }))
vi.mock('../../workspace', () => ({
  addDroppedFolders: async (paths: string[]) => {
    added.paths.push(paths)
    return paths[0]
  },
}))

const { mayCarryFolder, useFolderDrop } = await import('./folderDrop')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Item = { kind: string; type: string }
/** What the system hands a drag from its file manager: a folder is an item with no type. */
const transfer = (items: Item[], types = ['Files']) =>
  ({
    types,
    items,
    files: items.map((item, i) => new File([''], `f${i}`, { type: item.type })),
    dropEffect: 'none',
  }) as unknown as DataTransfer

const FOLDER = { kind: 'file', type: '' }
const PICTURE = { kind: 'file', type: 'image/png' }

let shell: { droppedFolderPaths?: (files: File[]) => Promise<string[]> } | undefined
beforeEach(() => {
  added.paths = []
  shell = { droppedFolderPaths: async (files) => files.map((file) => `E:\\drop\\${file.name}`) }
  ;(globalThis as { harness?: unknown }).harness = shell
})
afterEach(() => {
  delete (globalThis as { harness?: unknown }).harness
})

describe('a drag over the sidebar', () => {
  it('is offered when an item may be a folder', () => {
    expect(mayCarryFolder(transfer([FOLDER]))).toBe(true)
    expect(mayCarryFolder(transfer([PICTURE, FOLDER]))).toBe(true)
  })

  it('is refused for typed files only, a drag of text, and outside the desktop app', () => {
    expect(mayCarryFolder(transfer([PICTURE]))).toBe(false)
    expect(mayCarryFolder(transfer([], ['text/plain']))).toBe(false)
    expect(mayCarryFolder(null)).toBe(false)
    delete (globalThis as { harness?: unknown }).harness
    expect(mayCarryFolder(transfer([FOLDER]))).toBe(false)
  })
})

describe('a drop on the sidebar', () => {
  let root: Root
  let box: HTMLElement
  let seen: { over: boolean; handlers: ReturnType<typeof useFolderDrop>['handlers'] }
  const onAdded = vi.fn()
  function Rail() {
    seen = useFolderDrop(onAdded)
    return null
  }
  beforeEach(() => {
    onAdded.mockReset()
    box = document.createElement('div')
    root = createRoot(box)
    act(() => root.render(<Rail />))
  })
  afterEach(() => act(() => root.unmount()))

  const event = (dataTransfer: DataTransfer) => {
    const e = {
      dataTransfer,
      preventDefault: vi.fn(),
      currentTarget: box,
      relatedTarget: null,
    }
    return e as unknown as React.DragEvent & { preventDefault: ReturnType<typeof vi.fn> }
  }

  it('shows the place to drop while a folder is over it, and takes the drop', async () => {
    const over = event(transfer([FOLDER]))
    act(() => seen.handlers.onDragOver(over))
    expect(over.preventDefault).toHaveBeenCalled()
    expect(seen.over).toBe(true)

    const dropped = event(transfer([FOLDER, FOLDER]))
    await act(async () => seen.handlers.onDrop(dropped))
    await act(async () => {})
    expect(dropped.preventDefault).toHaveBeenCalled()
    expect(seen.over).toBe(false)
    expect(added.paths).toEqual([['E:\\drop\\f0', 'E:\\drop\\f1']])
    expect(onAdded).toHaveBeenCalledWith('E:\\drop\\f0')
  })

  it('leaves the place when the drag leaves', () => {
    act(() => seen.handlers.onDragEnter(event(transfer([FOLDER]))))
    expect(seen.over).toBe(true)
    act(() => seen.handlers.onDragLeave(event(transfer([FOLDER]))))
    expect(seen.over).toBe(false)
  })

  it('refuses a drag of typed files: the no-drop cursor, nothing added', async () => {
    const over = event(transfer([PICTURE]))
    act(() => seen.handlers.onDragOver(over))
    expect(over.preventDefault).not.toHaveBeenCalled()
    expect(seen.over).toBe(false)
    await act(async () => seen.handlers.onDrop(event(transfer([PICTURE]))))
    expect(added.paths).toEqual([])
    expect(onAdded).not.toHaveBeenCalled()
  })

  it('opens nothing when the shell finds no folder in the drop', async () => {
    shell!.droppedFolderPaths = async () => []
    await act(async () => seen.handlers.onDrop(event(transfer([FOLDER]))))
    await act(async () => {})
    expect(onAdded).not.toHaveBeenCalled()
  })
})
