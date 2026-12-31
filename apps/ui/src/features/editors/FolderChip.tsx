/**
 * The folder a chat works in, in its header. Pressed, it offers where to open it: the code
 * editors on this computer (the one used last first, with its key), the file manager, and its
 * path. A chat in a checkout of its own opens that checkout, where its work is.
 */
import { useRef, useState } from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { copyText } from '../../clipboard'
import { revealEntry } from '../../host'
import { PathIcon } from '../../icons'
import { FolderIcon, FolderOpenIcon } from '../../pages/NavIcons'
import { REVEAL, WINDOWS } from '../../system'
import { Tip } from '../../Tip'
import { useKeys } from '../shortcuts/keys'
import { sayNotice } from '../sidebar/store'
import { EDITOR_KEYS, openInEditor, useEditors } from './editors'
import { EditorIcon } from './EditorIcon'

const EDITOR = 'editor:'

export function FolderChip({ name, folder }: { name: string; folder: string }) {
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const editors = useEditors()
  const keys = useKeys()('editor', EDITOR_KEYS)
  const choices: Choice[] = [
    ...editors.map((editor, at) => ({
      id: EDITOR + editor.id,
      label: editor.name,
      icon: <EditorIcon editor={editor} />,
      ...(at === 0 && keys ? { end: keys } : {}),
    })),
    { id: 'reveal', label: REVEAL, icon: <FolderOpenIcon /> },
  ]
  const pick = (id: string) => {
    if (id === 'reveal') return revealEntry(folder)
    const editor = editors.find((one) => EDITOR + one.id === id)
    if (editor) void openInEditor({ root: folder }, editor)
  }
  return (
    <>
      <button
        ref={chip}
        className="yl-thread__chip yl-hov"
        aria-label={`Folder: ${name}`}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
      >
        <FolderIcon size={14} />
        <span className="yl-thread__name">{name}</span>
        {!menu && <Tip label="Open folder" {...(editors.length > 0 && keys ? { keys } : {})} />}
      </button>
      <ChoiceMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={chip}
        label="Open folder"
        width={WINDOWS ? 248 : 232}
        choices={choices}
        value=""
        actions={[
          {
            id: 'copy-path',
            label: 'Copy path',
            icon: <PathIcon />,
            onSelect: () => {
              setMenu(null)
              void copyText(folder).catch(() => sayNotice('Couldn’t copy the path.'))
            },
          },
        ]}
        onPick={(id) => {
          setMenu(null)
          pick(id)
        }}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) chip.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
