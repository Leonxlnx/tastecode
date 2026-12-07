/**
 * New project: a dialog over the window (the sidebar's New project, the project menu's
 * Clone a repository…, search), not a page, so the tab you're on keeps its name. Remade at
 * the user's ask ("the ui, the style, animations, so many issues, sizes"); the first one
 * had a segmented well of kinds with a gliding pill, a field per thing on grey cards, a
 * grid of 60 icons unfolding in the dialog and a note that wrapped in the tray. Don't bring
 * those back.
 *
 * It's the menus' sheet, wider: a white card on the tray grey, hung at the top of the
 * window over a dimmed window, coming and going as every menu does. The card leads with
 * the project itself: the icon it'll wear, in its colour (a button: the icons and colours
 * are a menu of their own, `IconMenu.tsx`) beside its name, a big field, with where it goes under it (pressed, the
 * system's folder picker changes that). A clone has its address over that, in a field like
 * the model picker's search; an empty folder has Set up git under it as a switch row; an
 * existing folder is picked with the system's picker by pressing the name. The tray holds
 * the kind as a chip, as the chat box's tray does (a `ChoiceMenu`), then Cancel and the
 * verb, grey until it can go, its ink coming in as the chat box's send does. Rows that come
 * and go with the kind fold (`.yl-acc`), so the card's height glides.
 *
 * Done, the folder joins the projects with its icon and colour, chosen, and New chat comes up on it.
 * Escape (a menu first), Cancel or a press outside closes it. Styles: desktop.css.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChoiceMenu } from './ChoiceMenu'
import { cloneProject, createProject, projectsHome } from './connect'
import { pickFolder } from './host'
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
import { addFolder } from './workspace'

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

/** As every menu: it fades out in 100ms, then it's taken away. */
const EXIT_MS = 100

/** The folder a clone lands in by default: the last part of its address. */
const cloneName = (url: string) =>
  url
    .trim()
    .replace(/\/+$/, '')
    .split(/[/:]/)
    .pop()
    ?.replace(/\.git$/, '') ?? ''

const isAddress = (url: string) => /^(https:\/\/|git@|ssh:\/\/)\S+$/.test(url.trim())

export function NewProject({
  start,
  onDone,
}: {
  start: ProjectKind
  /** The project was made (and chosen). */
  onDone: () => void
}) {
  const [kind, setKind] = useState(start)
  const [closing, setClosing] = useState(false)
  const [icon, setIcon] = useState<string | undefined>(undefined)
  const [color, setColor] = useState('')
  /** The icon came from the menu: it comes in small and soft (not as it opens). */
  const [iconMoved, setIconMoved] = useState(false)
  const [iconMenu, setIconMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [kindMenu, setKindMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [git, setGit] = useState(true)
  const [parent, setParent] = useState('')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sheet = useRef<HTMLDivElement>(null)
  const urlField = useRef<HTMLInputElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const chooser = useRef<HTMLButtonElement>(null)
  const glyph = useRef<HTMLButtonElement>(null)
  const kindChip = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let live = true
    void projectsHome().then((path) => live && setParent((was) => was || path))
    return () => {
      live = false
    }
  }, [])

  const close = () => {
    if (closing) return
    setClosing(true)
    setKindMenu(null)
    setIconMenu(null)
    setTimeout(closeNewProject, EXIT_MS)
  }

  // Focus goes to what the kind asks for first: the address, the name, or the folder.
  useEffect(() => {
    const target = kind === 'clone' ? urlField : kind === 'empty' ? nameField : chooser
    // After the fold has let the field out (an inert one can't take focus).
    const timer = setTimeout(() => target.current?.focus({ preventScroll: true }), 20)
    return () => clearTimeout(timer)
  }, [kind])

  // Escape closes it, but a menu of its own closes first (the menu sees to that).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || kindMenu || iconMenu) return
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
  }

  const the = KINDS.find((one) => one.id === kind)!
  const suggested = kind === 'clone' ? cloneName(url) : ''
  const finalName = name.trim() || suggested
  const ready =
    !busy &&
    (kind === 'folder'
      ? !!folder
      : kind === 'clone'
        ? isAddress(url) && !!parent
        : !!finalName && !!parent)

  const pickParent = async () => {
    const path = await pickFolder()
    if (path) setParent(path)
  }

  const pickExisting = async () => {
    const path = await pickFolder()
    if (!path) return
    setFolder(path)
    setError('')
  }

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError('')
    const made =
      kind === 'folder'
        ? { path: folder }
        : kind === 'clone'
          ? await cloneProject(parent, url.trim(), name.trim() || undefined)
          : await createProject(parent, finalName, git)
    if (!made.path) {
      setBusy(false)
      setError(made.error ?? 'That didn’t work.')
      return
    }
    await addFolder(made.path, icon, color)
    setBusy(false)
    onDone()
    close()
  }

  const where = parent
    ? // Cut from the start when it's long (right to left), kept left to right by the marks.
      `‎${shortPath(parent)}${SEP}${finalName || 'project-name'}‎`
    : '…'

  return createPortal(
    <>
      <div
        className="yl-np__scrim"
        data-closing={closing || undefined}
        onPointerDown={() => {
          if (!kindMenu && !iconMenu) close()
        }}
      />
      <div
        ref={sheet}
        className="yl-dd yl-np"
        role="dialog"
        aria-modal
        aria-label="New project"
        data-closing={closing || undefined}
        onKeyDown={(e) => {
          const target = e.target as HTMLElement
          if (e.key !== 'Enter' || e.shiftKey || target.tagName !== 'INPUT') return
          if (!sheet.current?.contains(target)) return
          e.preventDefault()
          void submit()
        }}
      >
        <div className="yl-dd__card yl-np__card">
          {/* A clone's address, over the rest. */}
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
                  placeholder="https://github.com/owner/name"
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

          {/* The project: the icon it wears, its name and where it goes. */}
          <div className="yl-np__id">
            <button
              ref={glyph}
              type="button"
              className="yl-np__glyph yl-hov yl-tipped"
              aria-label="Icon and colour"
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
              {!iconMenu && <Tip label="Icon and colour" />}
            </button>

            {kind === 'folder' ? (
              <button
                ref={chooser}
                type="button"
                className="yl-np__words yl-np__choose yl-hov"
                onClick={() => void pickExisting()}
              >
                <span className="yl-np__title" data-quiet={!folder || undefined}>
                  {folder ? folderName(folder) : 'Choose a folder…'}
                </span>
                <span className="yl-np__where">
                  <span className="yl-np__path">
                    {folder ? `‎${shortPath(folder)}‎` : 'A folder already on this computer'}
                  </span>
                  {folder && <span className="yl-np__change">Change</span>}
                </span>
              </button>
            ) : (
              <div className="yl-np__words">
                <input
                  ref={nameField}
                  className="yl-np__title yl-np__name"
                  value={name}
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
                  aria-label={`Location: ${parent ? shortPath(parent) : ''}. Change`}
                  onClick={() => void pickParent()}
                >
                  <span className="yl-np__path">{where}</span>
                  <span className="yl-np__change">Change</span>
                </button>
              </div>
            )}
          </div>

          {/* An empty folder: git, or not. */}
          <div
            className="yl-acc"
            data-open={kind === 'empty' || undefined}
            inert={kind !== 'empty'}
          >
            <div className="yl-acc__inner">
              <button
                type="button"
                className="yl-dd__item yl-np__row yl-hov"
                role="switch"
                aria-checked={git}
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

          <div className="yl-acc" data-open={error ? '' : undefined}>
            <div className="yl-acc__inner">
              <p className="yl-np__error" role="alert">
                {error}
              </p>
            </div>
          </div>
        </div>

        <footer className="yl-np__foot">
          <button
            ref={kindChip}
            type="button"
            className="yl-chat__chip yl-np__kind"
            aria-label={`Kind: ${the.label}`}
            aria-haspopup="dialog"
            aria-expanded={!!kindMenu}
            disabled={busy}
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
            <ChevronIcon size={12} className="yl-np__kind-chevron" />
          </button>
          <button type="button" className="yl-np__btn yl-np__cancel yl-hov" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="yl-np__go"
            data-ready={ready || busy || undefined}
            aria-disabled={!ready}
            aria-busy={busy || undefined}
            onClick={() => void submit()}
          >
            {busy && <RunningIcon kind="chase" />}
            <SwapText text={busy ? the.busy : the.verb} />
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
