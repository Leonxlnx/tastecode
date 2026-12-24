/**
 * Settings › Appearance, first: every theme as a small picture of the app in it (ThemePicture.tsx),
 * the person's own before those that come with the app. Click puts one on, from where it was
 * clicked; the pointer over one lets its wallpaper move.
 */
import type { Theme } from '@harness/contracts'
import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { DuplicateIcon, FileIcon, MoreIcon, PencilIcon, PlusIcon, TrashIcon } from '../../icons'
import { Heading, Segments } from '../../Settings'
import { setThemeChoice, shownLook, useThemeChoice, type Look, type ThemeChoice } from '../../theme'
import {
  editable,
  editorResumed,
  editorView,
  editTheme,
  leaveEditor,
  makeOwnTheme,
  useComingBack,
} from './editor'
import {
  chooseTheme,
  isBuiltInTheme,
  takeThemeAway,
  useCurrentTheme,
  useShownLook,
  useThemes,
  useThemeSelection,
} from './index'
import { openThemeFile } from './open'
import { problemSentence } from './problems'
import { faultsOf, themesView } from './store'
import { pictureLook, ThemePicture } from './ThemePicture'

const words = (error: unknown) => (error instanceof Error ? error.message : String(error))
type Point = { x: number; y: number }

export function Gallery() {
  const { themes, available } = useThemes()
  const choice = useThemeChoice()
  const selection = useThemeSelection()
  const shown = useShownLook()
  const current = useCurrentTheme()
  const comingBack = useComingBack()
  const [failed, setFailed] = useState<string>()
  const [busy, setBusy] = useState(false)

  const run = (what: () => Promise<unknown>) => {
    setFailed(undefined)
    what().catch((error: unknown) => setFailed(words(error)))
  }
  /** The same with a theme that is edited beside this page: it is left first, and what was asked
      for does not happen while the person goes on with it. */
  const turnTo = (what: () => Promise<unknown>) => leaveEditor(() => run(what))
  /** A copy of `from`, or of what is on by then: a new theme that is edited may not stay. */
  const make = async (from?: Theme) => {
    if (busy) return
    setBusy(true)
    // Changes the app quit with may still be on their way back: they are asked about as well.
    await editorResumed()
    setBusy(false)
    turnTo(async () => {
      setBusy(true)
      await makeOwnTheme(from ?? themesView().current[shownLook()]).finally(() => setBusy(false))
    })
  }
  const edit = async (theme: Theme) => {
    await editorResumed()
    if (editorView()?.id !== theme.id) turnTo(() => editTheme(theme))
  }

  /** The person's own: those with the look on the page before those without. */
  const own = themes
    .filter((theme) => !isBuiltInTheme(theme.id))
    .toSorted((a, b) => Number(!a.sides[shown]) - Number(!b.sides[shown]))
  const shipped = themes.filter((theme) => isBuiltInTheme(theme.id))
  /** With System, two themes may take turns: one while it is dark, one while it is light. */
  const turns = choice === 'system' && selection.dark !== selection.light
  const nameOf = (id: string) => themes.find((theme) => theme.id === id)?.name ?? 'Syntax'

  /** The look worth a mark: the one it waits for, or the only one it has. */
  const markOf = (theme: Theme): Mark | undefined => {
    const other = shown === 'dark' ? 'light' : 'dark'
    if (turns && selection[other] === theme.id) return { look: other, waits: true }
    const looks = Object.keys(theme.sides)
    return looks.length === 1 ? { look: looks[0] as Look, waits: false } : undefined
  }

  // Arrows move between the pictures; only Enter or a click puts one on.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const grid = e.currentTarget
    const across = getComputedStyle(grid).gridTemplateColumns.split(' ').length
    const step = { ArrowRight: 1, ArrowDown: across, ArrowLeft: -1, ArrowUp: -across }[e.key]
    if (!step) return
    const tiles = [...grid.querySelectorAll<HTMLElement>('.yl-theme__tile')]
    const next = tiles[tiles.indexOf(document.activeElement as HTMLElement) + step]
    if (!next) return
    e.preventDefault()
    next.focus()
  }

  const group = (label: string, list: readonly Theme[]) => (
    <div className="yl-themes" role="group" aria-label={label} onKeyDown={onKeyDown}>
      {list.map((theme) => (
        <Tile
          key={theme.id}
          theme={theme}
          look={pictureLook(theme, shown)}
          on={theme.id === current.id}
          mark={markOf(theme)}
          onUse={(from) => {
            // The one that is edited is on already.
            if (editorView()?.id === theme.id) return
            turnTo(() => chooseTheme(theme.id, { show: true, smooth: true, from }))
          }}
          onEdit={() => void edit(theme)}
          onCopy={available ? () => void make(theme) : undefined}
          onOpen={(file) => run(() => openThemeFile(theme, file))}
          onDelete={() => run(() => takeThemeAway(theme))}
        />
      ))}
    </div>
  )

  return (
    <>
      <Heading title="Theme">
        <span className="yl-themes__do">
          {available && (
            <button
              type="button"
              className="yl-set__btn yl-themes__make"
              data-soft=""
              disabled={busy}
              onClick={() => void make()}
            >
              <PlusIcon size={13} />
              Make your own
            </button>
          )}
          <Segments<ThemeChoice>
            label="Light or dark"
            value={choice}
            onChange={setThemeChoice}
            options={[
              { id: 'system', label: 'System' },
              { id: 'light', label: 'Light' },
              { id: 'dark', label: 'Dark' },
            ]}
          />
        </span>
      </Heading>
      {comingBack !== undefined && (
        <p className="yl-themes__note" role="status">
          {`Your unsaved changes to “${comingBack}” come back as soon as the app has finished starting.`}
        </p>
      )}
      {failed && (
        <p className="yl-themes__note" role="alert">
          {failed}
        </p>
      )}
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-themes__card">
          {own.length > 0 && (
            <>
              <h3 className="yl-themes__title">Yours</h3>
              {group('Your themes', own)}
              <h3 className="yl-themes__title">Included</h3>
            </>
          )}
          {group('Included themes', shipped)}
          {turns && (
            <p className="yl-themes__note">
              {`${nameOf(selection.dark)} while the system is dark, ${nameOf(selection.light)} while it is light.`}
            </p>
          )}
        </div>
      </div>
    </>
  )
}

function Tile({
  theme,
  look,
  on,
  mark,
  onUse,
  onEdit,
  onCopy,
  onOpen,
  onDelete,
}: {
  theme: Theme
  look: Look
  on: boolean
  mark: Mark | undefined
  /** `from`: where the new look comes up. */
  onUse: (from: Point) => void
  onEdit: () => void
  onCopy: (() => void) | undefined
  onOpen: (file?: string) => void
  onDelete: () => void
}) {
  const [over, setOver] = useState(false)
  const [menu, setMenu] = useState<{ open: boolean; keys: boolean; point?: Point }>()
  const more = useRef<HTMLButtonElement>(null)
  const tile = useRef<HTMLButtonElement>(null)
  const own = !isBuiltInTheme(theme.id)
  const broken = Object.keys(theme.sides).length === 0
  const problem = own ? problemSentence(theme, faultsOf(theme)) : undefined
  const ways: (Choice & { run: () => void })[] = [
    ...(own && editable(theme)
      ? [{ id: 'edit', label: 'Edit', icon: <PencilIcon />, run: onEdit }]
      : []),
    ...(onCopy && !broken
      ? [
          {
            id: 'copy',
            label: own ? 'Duplicate' : 'Duplicate and edit',
            icon: <DuplicateIcon />,
            run: onCopy,
          },
        ]
      : []),
    ...(own
      ? [
          { id: 'open', label: 'Open file', icon: <FileIcon />, run: () => onOpen() },
          { id: 'delete', label: 'Delete', icon: <TrashIcon />, run: onDelete },
        ]
      : []),
  ]
  const use = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail > 0) return onUse({ x: e.clientX, y: e.clientY })
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect()
    onUse({ x: left + width / 2, y: top + height / 2 })
  }
  return (
    <div
      className="yl-theme"
      data-on={on || undefined}
      data-menu={menu?.open || undefined}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onContextMenu={(e) => {
        if (ways.length === 0) return
        e.preventDefault()
        setMenu({ open: true, keys: false, point: { x: e.clientX, y: e.clientY } })
      }}
    >
      <button
        ref={tile}
        type="button"
        className="yl-theme__tile"
        aria-pressed={on}
        disabled={broken}
        onClick={use}
      >
        <span className="yl-theme__frame">
          <ThemePicture theme={theme} look={look} moving={over} />
          {problem && <WarnMark />}
        </span>
        <span className="yl-theme__name">
          <span>{theme.name}</span>
          {mark && <LookMark {...mark} />}
        </span>
      </button>
      {problem && (
        <p className="yl-theme__wrong" role="status">
          {problem.short}{' '}
          {theme.path && (
            <button type="button" onClick={() => onOpen(problem.file)}>
              Open file
            </button>
          )}
        </p>
      )}
      {ways.length > 0 && (
        <button
          ref={more}
          type="button"
          className="yl-theme__more"
          aria-label={`More for ${theme.name}`}
          aria-haspopup="menu"
          aria-expanded={menu?.open ?? false}
          onClick={(e) => setMenu({ open: true, keys: e.detail === 0 })}
        >
          <MoreIcon size={14} />
        </button>
      )}
      {menu && (
        <ChoiceMenu
          open={menu.open}
          fromKeys={menu.keys}
          anchor={menu.point ? tile : more}
          {...(menu.point ? { point: menu.point } : {})}
          label={theme.name}
          width={188}
          choices={ways}
          value=""
          onPick={(id) => ways.find((way) => way.id === id)?.run()}
          onClose={() => setMenu((was) => was && { ...was, open: false })}
        />
      )}
    </div>
  )
}

type Mark = { look: Look; waits: boolean }

/** A moon or a sun: the only look a theme has, or the one it waits for with System. */
function LookMark({ look, waits }: Mark) {
  const dark = look === 'dark'
  const said = waits
    ? `Used while the system is ${dark ? 'dark' : 'light'}`
    : dark
      ? 'Dark only'
      : 'Light only'
  return (
    <svg
      className="yl-theme__look"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      role="img"
      aria-label={said}
    >
      <title>{said}</title>
      {dark ? (
        <path d="M10.2 7.3A4.4 4.4 0 0 1 4.7 1.8a4.4 4.4 0 1 0 5.5 5.5Z" />
      ) : (
        <>
          <circle cx="6" cy="6" r="2.1" />
          <path d="M6 1v1M6 10v1M1 6h1M10 6h1M2.5 2.5l.7.7M8.8 8.8l.7.7M9.5 2.5l-.7.7M3.2 8.8l-.7.7" />
        </>
      )}
    </svg>
  )
}

const WarnMark = () => (
  <svg className="yl-theme__warn" width="22" height="22" viewBox="0 0 22 22" aria-hidden>
    <circle cx="11" cy="11" r="11" />
    <path d="M11 6v6M11 15.4v.1" />
  </svg>
)
