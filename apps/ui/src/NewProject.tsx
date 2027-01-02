import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChoiceMenu } from './ChoiceMenu'
import { cloneProject, createProject, projectsHome } from './connect'
import { keepHome, keepKind, lastHome, repoAddress, repoName } from './features/projects/address'
import { Fold } from './Fold'
import { foldersIn, foldersOf } from './features/sidebar/folderDrop'
import { pickFolder, pickFolders } from './host'
import { BranchIcon, RunningIcon } from './icons'
import { closeNewProject, type ProjectKind } from './projectDialog'
import {
  ChevronIcon,
  CloneIcon,
  FolderOpenIcon,
  NewProjectIcon,
  ProjectIcon,
} from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { SEP, shortPath } from './paths'
import { folderName } from './places'
import { IconMenu } from './IconMenu'
import { colorValue } from './projectLook'
import { Tip } from './Tip'
import { placeProjects } from './features/folders/folders'
import { addFolder, openFolders, projectAt } from './workspace'

const KINDS: {
  id: ProjectKind
  label: string
  detail: string
  Icon: (props: { size?: number }) => ReactNode
  verb: string
  busy: string
}[] = [
  {
    id: 'empty',
    label: 'Empty folder',
    detail: 'A new folder, ready for code',
    Icon: NewProjectIcon,
    verb: 'Create',
    busy: 'Creating…',
  },
  {
    id: 'clone',
    label: 'Clone a repository',
    detail: 'From GitHub or any git address',
    Icon: CloneIcon,
    verb: 'Clone',
    busy: 'Cloning…',
  },
  {
    id: 'folder',
    label: 'Existing folder',
    detail: 'One already on this computer',
    Icon: FolderOpenIcon,
    verb: 'Add',
    busy: 'Adding…',
  },
]

const EXIT_MS = 100

/** Tab goes round inside the sheet: behind it the app can't be used. */
function keepInside(e: KeyboardEvent, sheet: HTMLElement | null) {
  const stops = [...(sheet?.querySelectorAll<HTMLElement>('button, input') ?? [])].filter(
    (one) => !one.closest('[inert]') && !one.matches(':disabled') && one.tabIndex >= 0,
  )
  const at = stops.indexOf(document.activeElement as HTMLElement)
  const to = e.shiftKey
    ? at <= 0
      ? stops.length - 1
      : null
    : at < 0 || at === stops.length - 1
      ? 0
      : null
  if (to === null) return
  e.preventDefault()
  stops[to]?.focus()
}

export function NewProject({
  start,
  into,
  onDone,
}: {
  start: ProjectKind
  /** The folder of the sidebar it goes into; null for the top of the list. */
  into?: string | null
  onDone: () => void
}) {
  const [kind, setKind] = useState(start)
  const [closing, setClosing] = useState(false)
  const [icon, setIcon] = useState<string | undefined>(undefined)
  const [color, setColor] = useState('')
  const [iconMoved, setIconMoved] = useState(false)
  const [iconMenu, setIconMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [kindMenu, setKindMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [git, setGit] = useState(true)
  const [parent, setParent] = useState(lastHome)
  // Existing ones can be several: each becomes a project of its own.
  const [folders, setFolders] = useState<string[]>([])
  const folder = folders[0] ?? ''
  const several = kind === 'folder' && folders.length > 1
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Made, with something to know about it: said here until Done closes the sheet.
  const [note, setNote] = useState('')
  const sheet = useRef<HTMLDivElement>(null)
  const urlField = useRef<HTMLInputElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const chooser = useRef<HTMLButtonElement>(null)
  const glyph = useRef<HTMLButtonElement>(null)
  const kindChip = useRef<HTMLButtonElement>(null)
  const goButton = useRef<HTMLButtonElement>(null)
  // A clone can take minutes, and its icon is often chosen meanwhile: what counts is the last one.
  const look = useRef({ icon, color })
  useEffect(() => {
    look.current = { icon, color }
  })
  // One per sheet: closing it while a project is being made calls that off.
  const [calledOff] = useState(() => new AbortController())
  // Where the keyboard was, to give it back; and whether a project was made, which takes it.
  const before = useRef<Element | null>(null)
  const made = useRef(false)

  useEffect(() => {
    before.current = document.activeElement
  }, [])

  useEffect(() => {
    let live = true
    void projectsHome().then((path) => live && setParent((was) => was || path))
    return () => {
      live = false
    }
  }, [])

  const close = () => {
    if (closing) return
    if (busy) calledOff.abort()
    setClosing(true)
    setKindMenu(null)
    setIconMenu(null)
    // The chat box of the new project takes the keyboard only now: behind an open sheet, what is
    // typed would go there unseen.
    if (made.current) onDone()
    else if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
    setTimeout(closeNewProject, EXIT_MS)
  }

  useEffect(() => {
    // With its folder chosen there is only Add left: Enter does that, and doesn't ask again.
    const target =
      kind === 'clone' ? urlField : kind === 'empty' ? nameField : folder ? goButton : chooser
    const timer = setTimeout(() => target.current?.focus({ preventScroll: true }), 20)
    return () => clearTimeout(timer)
  }, [kind, folder])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (kindMenu || iconMenu || e.isComposing) return
      if (e.key === 'Tab') return keepInside(e, sheet.current)
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  const choose = (next: ProjectKind) => {
    if (next === kind || busy) return
    setKind(next)
    setError('')
    // There is nothing to do first but to choose the folder.
    if (next === 'folder' && !folder) void pickExisting()
  }

  const the = KINDS.find((one) => one.id === kind)!
  const address = kind === 'clone' ? repoAddress(url) : null
  const suggested = address ? repoName(address) : ''
  const finalName = name.trim() || suggested
  const ready =
    !busy &&
    (kind === 'folder'
      ? !!folder
      : kind === 'clone'
        ? !!address && !!parent
        : !!finalName && !!parent)

  const pickParent = async () => {
    const path = await pickFolder()
    if (path) setParent(path)
  }

  const pickExisting = async () => {
    const paths = await pickFolders()
    if (!paths.length) return
    setFolders(paths)
    setError('')
  }

  /** Folders dropped on the sheet are chosen, as from the dialog. */
  const takeDropped = async (files: File[]) => {
    const paths = await foldersOf(files)
    if (!paths.length) return setError('That isn’t a folder that can be opened.')
    setKind('folder')
    setFolders(paths)
    setError('')
  }

  const submit = async () => {
    if (note) return close()
    if (!busy && kind === 'clone' && url.trim() && !address)
      return setError('That isn’t a repository. Paste its address, or owner/name for GitHub.')
    if (!ready) return
    setBusy(true)
    setError('')
    const result =
      kind === 'folder'
        ? { path: folder }
        : kind === 'clone'
          ? await cloneProject(parent, address!, name.trim() || undefined, calledOff.signal)
          : await createProject(parent, finalName, git, calledOff.signal)
    if (!result.path) {
      // Cancelled meanwhile: the folder is gone again and the sheet is closed.
      if (calledOff.signal.aborted) return
      // Where the last project went is no longer there (a drive that was unplugged).
      const usual = 'noPlace' in result && result.noPlace ? await projectsHome() : parent
      setBusy(false)
      if (usual !== parent) {
        setParent(usual)
        return setError(`${shortPath(parent)} is gone. The project goes to the folder above now.`)
      }
      setError(result.error ?? 'That didn’t work.')
      return
    }
    if (kind !== 'folder') keepHome(parent)
    keepKind(kind)
    // Also when the cancel came too late to stop it: a folder that is there is listed.
    // First its place, so that it comes up where it stays.
    if (into)
      placeProjects(
        (several ? folders : [result.path]).map((path) => projectAt(path) ?? path),
        into,
      )
    if (several) await openFolders(folders)
    else await addFolder(result.path, look.current.icon, look.current.color)
    if (calledOff.signal.aborted) return
    setBusy(false)
    made.current = true
    if ('note' in result && result.note) {
      setNote(result.note)
      return
    }
    close()
  }

  // Its address, name and place are what is being made, or what was.
  const set = busy || !!note
  const asksGit = kind === 'empty' && !note
  const where = parent ? `‎${shortPath(parent)}${SEP}${finalName || 'project-name'}‎` : '…'

  return createPortal(
    <>
      <div
        className="yl-np__scrim"
        data-closing={closing || undefined}
        onPointerDown={() => {
          // A stray click beside it doesn't call off a clone under way: Cancel and Escape do.
          if (!kindMenu && !iconMenu && !busy) close()
        }}
      />
      <div
        ref={sheet}
        className="yl-dd yl-np"
        role="dialog"
        aria-modal
        aria-label="New project"
        data-closing={closing || undefined}
        onDragOver={(e) => {
          if (set || !foldersIn(e.dataTransfer, true)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDrop={(e) => {
          if (set || !foldersIn(e.dataTransfer, true)) return
          e.preventDefault()
          void takeDropped(Array.from(e.dataTransfer.files))
        }}
        onKeyDown={(e) => {
          const target = e.target as HTMLElement
          if (e.key !== 'Enter' || e.shiftKey || target.tagName !== 'INPUT') return
          // Enter that takes a word from an input method (Japanese, Chinese) is only typing.
          if (e.nativeEvent.isComposing) return
          if (!sheet.current?.contains(target)) return
          e.preventDefault()
          void submit()
        }}
      >
        <div className="yl-dd__card yl-np__card">
          <div
            className="yl-acc"
            data-open={kind === 'clone' || undefined}
            inert={kind !== 'clone'}
          >
            <div className="yl-acc__inner">
              <label className="yl-mp__search yl-np__address">
                <span className="yl-dd__icon">
                  <CloneIcon />
                </span>
                <input
                  ref={urlField}
                  className="yl-mp__input"
                  value={url}
                  readOnly={set}
                  placeholder="Address, or owner/name"
                  aria-label="Repository address"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    setUrl(e.target.value)
                    setError('')
                  }}
                />
              </label>
            </div>
          </div>

          <div className="yl-np__id">
            <button
              ref={glyph}
              type="button"
              className="yl-np__glyph yl-hov yl-tipped"
              aria-label="Icon and color"
              // One look for all of them would tell none apart.
              disabled={!!note || several}
              data-color={colorValue(color) ? '' : undefined}
              style={
                colorValue(color) ? ({ '--yl-pc': colorValue(color) } as CSSProperties) : undefined
              }
              aria-haspopup="listbox"
              aria-expanded={!!iconMenu}
              onClick={(e) => setIconMenu((open) => (open ? null : { fromKeys: e.detail === 0 }))}
            >
              <span
                key={icon ?? 'folder'}
                className="yl-np__glyph-in"
                data-fresh={iconMoved || undefined}
              >
                <ProjectIcon id={icon} size={20} />
              </span>
              {!iconMenu && <Tip label="Icon and color" />}
            </button>

            {kind === 'folder' ? (
              <button
                ref={chooser}
                type="button"
                className="yl-np__words yl-np__choose yl-hov"
                disabled={set}
                onClick={() => void pickExisting()}
              >
                <span className="yl-np__title" data-quiet={!folder || undefined}>
                  {several
                    ? `${folders.length} folders`
                    : folder
                      ? folderName(folder)
                      : 'Choose folders…'}
                </span>
                <span className="yl-np__where">
                  <span className="yl-np__path">
                    {several
                      ? folders.map(folderName).join(', ')
                      : folder
                        ? `‎${shortPath(folder)}‎`
                        : 'One or more already on this computer'}
                  </span>
                  {folder && !set && <span className="yl-np__change">Change</span>}
                </span>
              </button>
            ) : (
              <div className="yl-np__words">
                <input
                  ref={nameField}
                  className="yl-np__title yl-np__name"
                  value={name}
                  readOnly={set}
                  placeholder={suggested || (kind === 'clone' ? 'Name' : 'Project name')}
                  aria-label="Name"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    setName(e.target.value)
                    setError('')
                  }}
                />
                <button
                  type="button"
                  className="yl-np__where yl-np__where--btn"
                  disabled={set}
                  aria-label={`Location: ${parent ? shortPath(parent) : ''}. Change`}
                  onClick={() => void pickParent()}
                >
                  <span className="yl-np__path">{where}</span>
                  {!set && <span className="yl-np__change">Change</span>}
                </button>
              </div>
            )}
          </div>

          {/* It goes as the note comes: that is about git, and a switch still on would say otherwise. */}
          <div className="yl-acc" data-open={asksGit || undefined} inert={!asksGit}>
            <div className="yl-acc__inner">
              <button
                type="button"
                className="yl-dd__item yl-np__row yl-hov"
                role="switch"
                aria-checked={git}
                disabled={set}
                onClick={() => setGit(!git)}
              >
                <span className="yl-dd__icon">
                  <BranchIcon />
                </span>
                <span className="yl-dd__label">Set up git</span>
                <span className="yl-dd__end">On main</span>
                <span className="yl-switch" data-on={git || undefined} aria-hidden />
              </button>
            </div>
          </div>

          <Fold>
            {(error || note) && (
              <p className="yl-np__error" role="alert" data-note={(!error && note) || undefined}>
                {error || note}
              </p>
            )}
          </Fold>
        </div>

        <footer className="yl-np__foot">
          <button
            ref={kindChip}
            type="button"
            className="yl-chat__chip yl-np__kind"
            aria-label={`Kind: ${the.label}`}
            aria-haspopup="dialog"
            aria-expanded={!!kindMenu}
            disabled={busy || !!note}
            onClick={(e) => setKindMenu((open) => (open ? null : { fromKeys: e.detail === 0 }))}
          >
            <span
              key={kind}
              className="yl-chat__chip-icon"
              data-fresh={kind !== start || undefined}
            >
              <the.Icon />
            </span>
            <SwapText text={the.label} />
            {!note && <ChevronIcon size={12} className="yl-np__kind-chevron" />}
          </button>
          {/* Made is made: beside Done, Cancel would only look as if it could undo it. */}
          {!note && (
            <button type="button" className="yl-np__btn yl-np__cancel yl-hov" onClick={close}>
              Cancel
            </button>
          )}
          <button
            ref={goButton}
            type="button"
            className="yl-np__go"
            data-ready={ready || busy || !!note || undefined}
            aria-disabled={!ready && !note}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
          >
            {busy && <RunningIcon kind="chase" />}
            <SwapText text={note ? 'Done' : busy ? the.busy : the.verb} />
          </button>
        </footer>
      </div>

      <ChoiceMenu
        open={!!kindMenu}
        fromKeys={kindMenu?.fromKeys ?? false}
        anchor={kindChip}
        label="Kind"
        width={264}
        twoLine
        choices={KINDS.map((one) => ({
          id: one.id,
          label: one.label,
          detail: one.detail,
          icon: <one.Icon />,
        }))}
        value={kind}
        onPick={(id) => choose(id as ProjectKind)}
        onClose={(returnFocus) => {
          setKindMenu(null)
          if (returnFocus) kindChip.current?.focus({ preventScroll: true })
        }}
      />
      <IconMenu
        open={!!iconMenu}
        anchor={glyph}
        icon={icon ?? 'folder'}
        color={color}
        onIcon={(id) => {
          setIcon(id === 'folder' ? undefined : id)
          setIconMoved(true)
        }}
        onColor={setColor}
        onClose={(returnFocus) => {
          setIconMenu(null)
          if (returnFocus) glyph.current?.focus({ preventScroll: true })
        }}
      />
    </>,
    document.querySelector('.nd') ?? document.body,
  )
}
