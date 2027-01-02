/**
 * The context of a project or a folder: a sheet over the window, built as New project is
 * (NewProject.tsx), with room to write. What agents should know there stands first, the files they
 * may want to read under it, and then what the folders around it say already, which holds here too.
 * Saved empty, the place has none any more.
 *
 * Ctrl or ⌘ Enter saves. Written words are never gone with one key or one press beside the sheet:
 * the first goes to Cancel, and only the next one closes.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ContextOf } from '@yolren/contracts'
import { Fold } from '../../Fold'
import { FileIcon, PlusIcon, RunningIcon } from '../../icons'
import { ChevronIcon, CloseIcon, ProjectIcon } from '../../pages/NavIcons'
import { SwapText } from '../../pages/SwapText'
import { shortPath } from '../../paths'
import { folderName } from '../../places'
import { colorClass } from '../../projectLook'
import { allProjects, useWorkspace } from '../../workspace'
import { pathOf } from '../answers/paths'
import { FolderGlyph } from './FolderMenu'
import {
  contextOf,
  contextsAround,
  foldersNow,
  sameContext,
  saveContext,
  showContextOf,
  takeLeft,
  useContextOpen,
  useFolders,
} from './folders'
import '../../styles/features/folders.css'

/** As the server takes them (packages/contracts, `CONTEXT_TEXT_MAX`, `CONTEXT_FILES_MAX`). */
const LONGEST = 4000
const MOST_FILES = 20
/** Where a count starts showing. */
const COUNT_FROM = LONGEST - 400
/** As every menu: it fades out in 100ms, then it's taken away. */
const EXIT_MS = 100

/** A file's name, whichever system its path is from. */
const baseName = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path

const idOf = (of: ContextOf) => ('folder' in of ? `folder:${of.folder}` : of.project)

/** The sheet, while one is open. Mounted once by the shell. */
export function ContextSheet() {
  const of = useContextOpen()
  return of && <Sheet key={idOf(of)} of={of} />
}

function Sheet({ of }: { of: ContextOf }) {
  const now = useFolders()
  const { opened } = useWorkspace()
  const [was, setWas] = useState(() => contextOf(foldersNow(), of))
  // Words that did not get to the server the last time come first.
  const [start] = useState(() => takeLeft(of) ?? was)
  const [text, setText] = useState(start?.text ?? '')
  const [files, setFiles] = useState<readonly string[]>(start?.files ?? [])
  /** Somebody else wrote here since this was opened, and it says something else now. */
  const [passed, setPassed] = useState(false)
  const [told, setTold] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [ask, setAsk] = useState<number | null>(null)
  const [closing, setClosing] = useState(false)
  const sheet = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  /** Where the keyboard was: it goes back there. */
  const before = useRef<Element | null>(null)

  const folder = 'folder' in of ? now.folders.find((one) => one.id === of.folder) : undefined
  const project =
    'project' in of ? allProjects(opened).find((one) => one.id === of.project) : undefined
  const name =
    'folder' in of ? (folder?.name ?? 'Folder') : (project?.name ?? folderName(of.project))
  const around = contextsAround(now, of)

  const refused = ask !== null && now.failed?.ask === ask ? now.failed.why : ''
  const saved = ask !== null && now.saved === ask
  const busy = ask !== null && !refused && !saved
  const words = text.trim()
  const changed = !sameContext({ text: words, files: [...files] }, was)
  const nothing = !words && files.length === 0
  const verb = busy ? 'Saving…' : nothing && was ? 'Remove' : 'Save'
  const ready = changed && words.length <= LONGEST && !busy && !closing

  // Saved in another window meanwhile. With nothing written here it is taken over, and otherwise
  // said: Save would put these words in the place of those.
  const live = contextOf(now, of)
  if (!sameContext(live, was)) {
    setWas(live)
    if (!changed) {
      setText(live?.text ?? '')
      setFiles(live?.files ?? [])
    } else if (!busy) setPassed(!sameContext(live, { text: words, files: [...files] }))
  }

  const close = () => {
    if (closing) return
    setClosing(true)
    setTimeout(() => {
      showContextOf(null)
      if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
    }, EXIT_MS)
  }
  /** Asked to close from beside the buttons: with something written, Cancel is where it goes on. */
  const leave = () => {
    if (changed && !saved && document.activeElement !== cancel.current) cancel.current?.focus()
    else close()
  }
  const save = () => {
    if (ready) setAsk(saveContext({ of, text: words, files: [...files] }))
  }

  const add = (picked: Iterable<File>) => {
    const paths = [...picked].map(pathOf)
    const known = paths.filter((one) => one !== undefined)
    const next = [...new Set([...files, ...known])]
    setFiles(next.slice(0, MOST_FILES))
    setNote(
      known.length < paths.length
        ? 'Files can only be added in the desktop app.'
        : next.length > MOST_FILES
          ? `${MOST_FILES} files are the most one place can have.`
          : '',
    )
  }

  useEffect(() => {
    before.current = document.activeElement
    const timer = setTimeout(() => {
      const at = field.current
      at?.focus({ preventScroll: true })
      at?.setSelectionRange(at.value.length, at.value.length)
    }, 20)
    return () => clearTimeout(timer)
  }, [])

  // Kept: it goes by itself.
  const closeNow = useRef(close)
  useEffect(() => {
    closeNow.current = close
  })
  useEffect(() => {
    if (saved) closeNow.current()
  }, [saved])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Tab') {
        const stops = [
          ...(sheet.current?.querySelectorAll<HTMLElement>('button, textarea') ?? []),
        ].filter((one) => !one.closest('[inert]') && !one.matches(':disabled'))
        const at = stops.indexOf(document.activeElement as HTMLElement)
        const last = stops.length - 1
        const to = e.shiftKey ? (at <= 0 ? last : null) : at < 0 || at === last ? 0 : null
        if (to === null) return
        e.preventDefault()
        return stops[to]?.focus()
      }
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      leave()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  return createPortal(
    <>
      <div className="yl-np__scrim" data-closing={closing || undefined} onPointerDown={leave} />
      <div
        ref={sheet}
        className="yl-dd yl-np f-context"
        role="dialog"
        aria-modal
        aria-label={`Context of ${name}`}
        data-closing={closing || undefined}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
          e.preventDefault()
          save()
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          e.stopPropagation()
          add(e.dataTransfer.files)
        }}
      >
        <div className="yl-dd__card yl-np__card">
          <div className="yl-np__id">
            <span className="yl-np__glyph f-context__glyph" aria-hidden>
              {'folder' in of ? (
                <FolderGlyph folder={folder ?? {}} size={20} />
              ) : (
                <ProjectIcon id={project?.icon} size={20} className={colorClass(project?.color)} />
              )}
            </span>
            <div className="yl-np__words">
              <span className="yl-np__title">{name}</span>
              <span className="yl-np__where">
                {'folder' in of
                  ? 'Agents know this in every project in this folder'
                  : 'Agents know this in every chat of this project'}
                {words.length >= COUNT_FROM && (
                  <span
                    className="f-context__count"
                    data-over={words.length > LONGEST ? '' : undefined}
                  >
                    {words.length.toLocaleString('en-US')} / {LONGEST.toLocaleString('en-US')}
                  </span>
                )}
              </span>
            </div>
          </div>

          <textarea
            ref={field}
            className="f-context__text"
            value={text}
            readOnly={busy}
            rows={5}
            placeholder="What is it, who is it for, what should agents watch out for?"
            aria-label="What agents should know"
            onChange={(e) => {
              setText(e.target.value)
              setAsk(null)
            }}
          />

          <div className="f-context__files">
            {files.map((file) => (
              <span key={file} className="f-context__file" title={shortPath(file)}>
                <FileIcon size={14} />
                <span className="f-context__file-name">{baseName(file)}</span>
                <button
                  type="button"
                  className="f-context__off yl-hov"
                  aria-label={`Take off ${baseName(file)}`}
                  disabled={busy}
                  onClick={() => {
                    setFiles(files.filter((one) => one !== file))
                    setNote('')
                    field.current?.focus({ preventScroll: true })
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </span>
            ))}
            <button
              type="button"
              className="f-context__add yl-hov"
              disabled={busy || files.length >= MOST_FILES}
              onClick={() => picker.current?.click()}
            >
              <PlusIcon size={14} />
              Add files
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(e.target.files ?? [])
                e.target.value = ''
              }}
            />
          </div>

          {around.length > 0 && (
            <div className="f-context__around">
              {around.map(({ folder: from, context }) => {
                const shown = told === from.id
                const first = context.text || context.files.map(baseName).join(', ')
                return (
                  <div key={from.id}>
                    <button
                      type="button"
                      className="yl-dd__item f-context__from yl-hov"
                      aria-expanded={shown}
                      onClick={() => setTold(shown ? null : from.id)}
                    >
                      <span className="yl-dd__icon">
                        <FolderGlyph folder={from} />
                      </span>
                      <span className="f-context__from-name">From {from.name}</span>
                      <span className="f-context__from-text">{first}</span>
                      <ChevronIcon size={12} className="f-context__chevron" />
                    </button>
                    <Fold>
                      {shown && (
                        <div className="f-context__from-all">
                          {context.text && <p>{context.text}</p>}
                          {context.files.map((file) => (
                            <span key={file} title={shortPath(file)}>
                              <FileIcon size={14} /> {baseName(file)}
                            </span>
                          ))}
                        </div>
                      )}
                    </Fold>
                  </div>
                )
              })}
            </div>
          )}

          <Fold>
            {(refused || note || (passed && changed)) && (
              <p className="yl-np__error" role="alert">
                {refused ||
                  note ||
                  'This was changed in another window. Save replaces it with what you wrote.'}
              </p>
            )}
          </Fold>
        </div>

        <footer className="yl-np__foot">
          <span className="f-context__when">Known from your next message on</span>
          <button
            ref={cancel}
            type="button"
            className="yl-np__btn yl-np__cancel yl-hov"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="yl-np__go"
            aria-label={verb}
            data-ready={ready || busy || undefined}
            aria-disabled={!ready}
            aria-busy={busy || undefined}
            onClick={save}
          >
            {busy && <RunningIcon kind="chase" />}
            <SwapText text={verb} />
          </button>
        </footer>
      </div>
    </>,
    document.querySelector('.nd') ?? document.body,
  )
}
