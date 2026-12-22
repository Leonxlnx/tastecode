/**
 * Settings › Appearance, first: every theme as a small picture of the app in it (ThemePicture.tsx).
 * Click puts one on with a soft fade of the whole window, the pointer over one lets its wallpaper
 * move, and the first tile makes a theme of the person's own from the one they have.
 */
import type { Theme } from '@harness/contracts'
import { useRef, useState, type KeyboardEvent } from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { DuplicateIcon, FileIcon, MoreIcon, PencilIcon, PlusIcon, TrashIcon } from '../../icons'
import { Heading, Segments } from '../../Settings'
import { setThemeChoice, useThemeChoice, type Look, type ThemeChoice } from '../../theme'
import { editable, editTheme, makeOwnTheme } from './editor'
import {
  bringThemeBack,
  chooseTheme,
  isBuiltInTheme,
  takeThemeAway,
  useCurrentTheme,
  useLeavingTheme,
  useShownLook,
  useThemes,
  useThemeSelection,
} from './index'
import { openThemeFile } from './open'
import { problemSentence } from './problems'
import { faultsOf } from './store'
import { pictureLook, ThemePicture } from './ThemePicture'

const words = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** More than this many broken files at once say nothing more. */
const PROBLEMS = 3

export function Gallery() {
  const { themes, available } = useThemes()
  const choice = useThemeChoice()
  const selection = useThemeSelection()
  const shown = useShownLook()
  const current = useCurrentTheme()
  const leaving = useLeavingTheme()
  const [failed, setFailed] = useState<string>()
  const [busy, setBusy] = useState(false)
  const grid = useRef<HTMLDivElement>(null)

  const run = (what: () => Promise<unknown>) => {
    setFailed(undefined)
    what().catch((error: unknown) => setFailed(words(error)))
  }
  const make = (from: Theme) => {
    if (busy) return
    setBusy(true)
    run(() => makeOwnTheme(from).finally(() => setBusy(false)))
  }

  const own = themes.filter((theme) => !isBuiltInTheme(theme.id))
  const shipped = themes.filter((theme) => isBuiltInTheme(theme.id))
  const problems = own.flatMap((theme) => {
    const said = problemSentence(theme, faultsOf(theme))
    return said ? [{ theme, ...said }] : []
  })
  /** The look a theme is used for while the page shows the other one. */
  const waits = (id: string): Look | undefined => {
    const other = shown === 'dark' ? 'light' : 'dark'
    return choice === 'system' && selection.dark !== selection.light && selection[other] === id
      ? other
      : undefined
  }

  // Arrows move between the pictures; only Enter or a click puts one on.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 3, ArrowLeft: -1, ArrowUp: -3 }[e.key]
    if (!step) return
    const tiles = [...(grid.current?.querySelectorAll<HTMLElement>('.yl-theme__tile') ?? [])]
    const next = tiles[tiles.indexOf(document.activeElement as HTMLElement) + step]
    if (!next) return
    e.preventDefault()
    next.focus()
  }

  return (
    <>
      <Heading title="Theme">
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
      </Heading>
      <div ref={grid} className="yl-themes" role="group" aria-label="Themes" onKeyDown={onKeyDown}>
        {available && (
          <div className="yl-theme">
            <button
              type="button"
              className="yl-theme__tile"
              disabled={busy}
              onClick={() => make(current)}
            >
              <span className="yl-theme__frame">
                <span className="yl-tp" data-new="">
                  <PlusIcon size={20} />
                </span>
              </span>
              <span className="yl-theme__name">Make your own</span>
            </button>
          </div>
        )}
        {[...own, ...shipped].map((theme) => (
          <Tile
            key={theme.id}
            theme={theme}
            look={pictureLook(theme, shown)}
            on={theme.id === (theme.sides[shown] ? selection[shown] : undefined)}
            waits={waits(theme.id)}
            onUse={() => run(() => chooseTheme(theme.id, { show: true, smooth: true }))}
            onEdit={() => run(() => editTheme(theme))}
            onCopy={available ? () => make(theme) : undefined}
            onOpen={() => run(() => openThemeFile(theme))}
            onDelete={() => run(() => takeThemeAway(theme))}
          />
        ))}
      </div>
      {leaving && (
        <p className="yl-themes__note" role="status">
          Deleted “{leaving.name}”.
          <button type="button" className="yl-set__btn" onClick={() => run(bringThemeBack)}>
            Undo
          </button>
        </p>
      )}
      {failed && (
        <p className="yl-themes__note" role="alert">
          {failed}
        </p>
      )}
      {problems.slice(0, PROBLEMS).map(({ theme, text, file }) => (
        <p key={theme.id} className="yl-themes__note" role="status">
          <span>{text}</span>
          {theme.path && (
            <button
              type="button"
              className="yl-set__btn"
              onClick={() => run(() => openThemeFile(theme, file))}
            >
              Open file
            </button>
          )}
        </p>
      ))}
    </>
  )
}

function Tile({
  theme,
  look,
  on,
  waits,
  onUse,
  onEdit,
  onCopy,
  onOpen,
  onDelete,
}: {
  theme: Theme
  look: Look
  on: boolean
  waits: Look | undefined
  onUse: () => void
  onEdit: () => void
  onCopy: (() => void) | undefined
  onOpen: () => void
  onDelete: () => void
}) {
  const [over, setOver] = useState(false)
  const [menu, setMenu] = useState<{ open: boolean; keys: boolean; point?: Point }>()
  const more = useRef<HTMLButtonElement>(null)
  const tile = useRef<HTMLButtonElement>(null)
  const own = !isBuiltInTheme(theme.id)
  const broken = Object.keys(theme.sides).length === 0
  const ways: (Choice & { run: () => void })[] = [
    ...(own && editable(theme)
      ? [{ id: 'edit', label: 'Edit', icon: <PencilIcon />, run: onEdit }]
      : []),
    ...(onCopy && !broken
      ? [
          {
            id: 'copy',
            label: own ? 'Duplicate' : 'Make a copy',
            icon: <DuplicateIcon />,
            run: onCopy,
          },
        ]
      : []),
    ...(own
      ? [
          { id: 'open', label: 'Open file', icon: <FileIcon />, run: onOpen },
          { id: 'delete', label: 'Delete', icon: <TrashIcon />, run: onDelete },
        ]
      : []),
  ]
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
        onClick={onUse}
      >
        <span className="yl-theme__frame">
          <ThemePicture theme={theme} look={look} moving={over} />
        </span>
        <span className="yl-theme__name">
          <span>{theme.name}</span>
          {waits && <LookMark look={waits} />}
        </span>
      </button>
      {own && (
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
type Point = { x: number; y: number }

/** Which look a theme waits for while the system shows the other: a moon or a sun. */
function LookMark({ look }: { look: Look }) {
  return (
    <svg
      className="yl-theme__look"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      role="img"
      aria-label={look === 'dark' ? 'Used when it is dark' : 'Used when it is light'}
    >
      {look === 'dark' ? (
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
