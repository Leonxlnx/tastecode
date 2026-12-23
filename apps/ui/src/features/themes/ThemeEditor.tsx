/**
 * A theme being edited, beside the app and not over it: three colours, the corners, the fonts and
 * the wallpaper, for each look. The window next to it is the preview: everything is in it while it
 * is dragged (editor.ts), and nothing is kept until Save.
 */
import type { Theme, ThemeSlider } from '@harness/contracts'
import { builtInThemes, paintOf, parseColour, hex } from '@harness/themes'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { PhotoIcon, TrashIcon } from '../../icons'
import { ChevronIcon, CloseIcon } from '../../pages/NavIcons'
import { Segments } from '../../Settings'
import { holdLook, type Look } from '../../theme'
import { Tip } from '../../Tip'
import { PICTURE_TYPES, PictureError, preparePicture } from '../backdrop/picture'
import { ColourField } from './ColourField'
import {
  change,
  closeEditor,
  endGroup,
  redo,
  saveEditor,
  takeOutside,
  turnTo,
  undo,
  useEditor,
  type EditorView,
} from './editor'
import {
  fileOf,
  wallpaperIn,
  withCorners,
  withFont,
  withSeed,
  withWallpaper,
  withWallpaperValue,
  type Seed,
  type ThemeFile,
} from './file'
import { fontsHere } from './fonts'
import { takeThemeAway, useShownLook, useTheme } from './index'
import { openThemeFile } from './open'
import { problemSentence } from './problems'
import { WallpaperPicture } from './ThemePicture'
import '../../styles/features/themes.css'

const MAC = /Mac|iP/.test(navigator.platform)
const keysOf = (key: string, shift = false) =>
  MAC ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl ${shift ? 'Shift ' : ''}${key}`
const LOOKS = ['dark', 'light'] as const satisfies readonly Look[]
const SEEDS = [
  { seed: 'base', label: 'Page' },
  { seed: 'text', label: 'Text' },
  { seed: 'accent', label: 'Accent' },
] as const satisfies readonly { seed: Seed; label: string }[]

export default function Editor({
  onAsk,
  onDeleted,
}: {
  /** Starts a chat with these words in its box. */
  onAsk: (words: string) => void
  /** The theme is gone: where Undo is should come up. */
  onDeleted: () => void
}) {
  const view = useEditor()
  return view ? <Panel key={view.id} view={view} onAsk={onAsk} onDeleted={onDeleted} /> : null
}

function Panel({
  view,
  onAsk,
  onDeleted,
}: {
  view: EditorView
  onAsk: (words: string) => void
  onDeleted: () => void
}) {
  const { theme, file } = view
  const kept = useTheme(view.id)
  const shown = useShownLook()
  const look: Look = theme.sides[shown] ? shown : theme.sides.dark ? 'dark' : 'light'
  const [picking, setPicking] = useState<Seed>()
  const [leaving, setLeaving] = useState(false)
  const panel = useRef<HTMLElement>(null)

  // The app was turned to a look the theme does not have: what is edited comes back up.
  useEffect(() => {
    if (look !== shown) holdLook(look)
  }, [look, shown])
  useEffect(() => panel.current?.focus({ preventScroll: true }), [])

  const close = () => {
    if (view.dirty) setLeaving(true)
    else closeEditor()
  }
  /** What others read is the file, so it holds what is on the page first. */
  const saved = async () => !view.dirty || (await saveEditor())

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const key = e.key.toLowerCase()
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (leaving) setLeaving(false)
      else if (picking) setPicking(undefined)
      else close()
      return
    }
    if (!(MAC ? e.metaKey : e.ctrlKey) || e.altKey) return
    if (key === 'z') (e.shiftKey ? redo : undo)()
    else if (key === 'y' && !e.shiftKey) redo()
    else if (key === 's' && !e.shiftKey) void saveEditor()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const side = theme.sides[look]
  const problem = problemSentence(
    theme,
    theme.problems.filter((one) => one.kind === 'error'),
  )
  return (
    <aside
      ref={panel}
      className="yl-tune"
      aria-label={`Edit ${theme.name}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerDownCapture={endGroup}
    >
      <header className="yl-tune__head">
        <NameField written={file['name']} name={theme.name} />
        <Tool label="Undo" keys={keysOf('Z')} disabled={!view.canUndo} onClick={undo}>
          <path d="M5.5 3 2.5 6l3 3M3 6h6.2a3.6 3.6 0 0 1 0 7.2H6.5" />
        </Tool>
        <Tool
          label="Redo"
          keys={MAC ? keysOf('Z', true) : keysOf('Y')}
          disabled={!view.canRedo}
          onClick={redo}
        >
          <path d="m10.5 3 3 3-3 3M13 6H6.8a3.6 3.6 0 0 0 0 7.2h2.7" />
        </Tool>
        <button type="button" className="nd-top__icon" aria-label="Close" onClick={close}>
          <CloseIcon size={14} />
          <Tip label="Close" keys="Esc" end />
        </button>
      </header>

      <div className="yl-tune__body">
        <Segments<Look>
          label="Look"
          value={look}
          onChange={turnTo}
          options={LOOKS.map((id) => {
            const name = id === 'dark' ? 'Dark' : 'Light'
            return { id, label: theme.sides[id] ? name : `Add ${name.toLowerCase()}` }
          })}
        />

        {side && (
          <section className="yl-tune__group" aria-label="Colours">
            {SEEDS.map(({ seed, label }) => (
              <ColourField
                key={`${look} ${seed}`}
                label={label}
                value={side[seed]}
                note={moved(theme, look, seed)}
                open={picking === seed}
                onOpen={(on) => setPicking(on ? seed : undefined)}
                onChange={(colour) =>
                  change((step) => ({ file: withSeed(step.file, look, seed, colour) }), seed)
                }
              />
            ))}
          </section>
        )}

        <section className="yl-tune__group" aria-label="Shape and type">
          <Slide
            label="Corners"
            value={theme.corners ?? 1}
            min={0}
            max={2}
            step={0.05}
            said={(value) => (value === 0 ? 'Square' : `${Math.round(value * 100)} %`)}
            onChange={(value) =>
              change((step) => ({ file: withCorners(step.file, value) }), 'corners')
            }
          />
          <FontRow kind="interface" label="Font" name={theme.fonts.interface} />
          <FontRow kind="code" label="Code font" name={theme.fonts.code} />
        </section>

        <Wallpaper view={view} look={look} />
      </div>

      <footer className="yl-tune__foot">
        {view.outside && (
          <p className="yl-tune__note" role="status">
            <span>The file was changed somewhere else.</span>
            <button type="button" className="yl-set__btn" onClick={takeOutside}>
              Show it
            </button>
          </p>
        )}
        {(view.failed ?? problem?.text) && (
          <p className="yl-tune__note" role="alert">
            {view.failed ?? problem?.text}
          </p>
        )}
        {leaving && view.dirty ? (
          <div className="yl-tune__ask" role="group" aria-label="Keep your changes?">
            <span>Keep your changes?</span>
            <button type="button" className="yl-set__btn" onClick={closeEditor}>
              Discard
            </button>
            <button
              type="button"
              className="yl-set__btn"
              data-ink=""
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              disabled={view.busy}
              onClick={() => void saveEditor().then((ok) => ok && closeEditor())}
            >
              Save
            </button>
          </div>
        ) : (
          <div className="yl-tune__ask">
            <button
              type="button"
              className="yl-set__btn yl-tipped"
              data-icon=""
              aria-label="Delete"
              disabled={!kept}
              onClick={() => {
                if (!kept) return
                closeEditor()
                void takeThemeAway(kept)
                onDeleted()
              }}
            >
              <TrashIcon size={15} />
              <Tip label="Delete" above />
            </button>
            <button
              type="button"
              className="yl-set__btn"
              onClick={() =>
                void saved().then((ok) => {
                  if (ok && kept) void openThemeFile(kept)
                })
              }
            >
              Open file
            </button>
            <button
              type="button"
              className="yl-set__btn"
              onClick={() =>
                void saved().then((ok) => {
                  if (ok)
                    onAsk(
                      `Help me with my theme “${theme.name}” (its id is ${view.id}). I would like it to `,
                    )
                })
              }
            >
              Ask an agent
            </button>
            <span className="yl-tune__gap" />
            <button
              type="button"
              className="yl-set__btn"
              data-ink=""
              disabled={!view.dirty || view.busy}
              onClick={() => void saveEditor()}
            >
              Save
            </button>
          </div>
        )}
      </footer>
    </aside>
  )
}

/** Its name, which is also where it is renamed. */
function NameField({ name, written }: { name: string; written: unknown }) {
  const text = typeof written === 'string' ? written : name
  return (
    <input
      className="yl-tune__name"
      aria-label="Name"
      value={text}
      maxLength={60}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => {
        const next = e.currentTarget.value
        change((step) => ({ file: { ...step.file, name: next } }), 'name')
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}

/** Why a colour looks a little different from the one chosen: words have to be readable on it. */
function moved(theme: Theme, look: Look, seed: Seed): string | undefined {
  const chosen = parseColour(theme.sides[look]?.[seed])
  const drawn = parseColour(paintOf(theme, look)?.colours[seed])
  if (!chosen || !drawn || hex({ ...drawn, a: 1 }) === hex(chosen)) return undefined
  return `Shown as ${hex({ ...drawn, a: 1 })}, so it can be read.`
}

function Tool({
  label,
  keys,
  disabled,
  onClick,
  children,
}: {
  label: string
  keys: string
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="nd-top__icon"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {children}
      </svg>
      <Tip label={label} keys={keys} end />
    </button>
  )
}

function Slide({
  label,
  value,
  min,
  max,
  step,
  said,
  onChange,
}: Pick<ThemeSlider, 'label' | 'value' | 'min' | 'max' | 'step'> & {
  said?: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <label className="yl-tune__row yl-bg__slide">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={said?.(value)}
        style={{ '--yl-slide': (value - min) / (max - min) } as CSSProperties}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
    </label>
  )
}

/** A font of this computer, or the app's own. */
function FontRow({
  kind,
  label,
  name,
}: {
  kind: 'interface' | 'code'
  label: string
  name: string | undefined
}) {
  const [menu, setMenu] = useState<{ open: boolean; keys: boolean }>()
  const anchor = useRef<HTMLButtonElement>(null)
  const fonts = fontsHere(kind)
  const mine = name && !fonts.some((one) => one.name === name) ? [{ name, label: name }] : []
  const choices: Choice[] = [
    { id: '', label: 'The app’s own', icon: <Letters /> },
    ...[...mine, ...fonts].map((one) => ({
      id: one.name,
      label: one.label,
      icon: <Letters font={one.name} />,
    })),
  ]
  return (
    <div className="yl-tune__row">
      <span>{label}</span>
      <button
        ref={anchor}
        type="button"
        className="yl-tune__pick"
        aria-label={`${label}: ${choices.find((one) => one.id === (name ?? ''))?.label ?? ''}`}
        aria-haspopup="dialog"
        aria-expanded={menu?.open ?? false}
        onClick={(e) => setMenu({ open: true, keys: e.detail === 0 })}
      >
        <span>{choices.find((one) => one.id === (name ?? ''))?.label}</span>
        <ChevronIcon size={12} />
      </button>
      {menu && (
        <ChoiceMenu
          open={menu.open}
          fromKeys={menu.keys}
          anchor={anchor}
          label={label}
          width={232}
          choices={choices}
          value={name ?? ''}
          {...(choices.length > 8 ? { search: 'Search fonts' } : {})}
          onPick={(id) => change((step) => ({ file: withFont(step.file, kind, id || undefined) }))}
          onClose={() => setMenu((was) => was && { ...was, open: false })}
        />
      )}
    </div>
  )
}
const Letters = ({ font }: { font?: string }) => (
  <span className="yl-tune__letters" style={font ? { fontFamily: `"${font}"` } : undefined}>
    Ag
  </span>
)

// ── the wallpaper ──

/** The programs that come with the app, for a theme of the person's own to take. */
const programs = () => builtInThemes().filter((theme) => Object.keys(theme.programs).length > 0)
const programOf = (theme: Theme) => Object.values(theme.programs)[0]

/** A wallpaper of the app's in the colours of the theme that is edited. */
function dressed(from: Theme, to: Theme, look: Look): Theme | undefined {
  const side = to.sides[look]
  const wallpaper = (from.sides[look] ?? from.sides.dark ?? from.sides.light)?.wallpaper
  if (!side || !wallpaper) return undefined
  return {
    ...from,
    version: `${side.base}${side.text}${side.accent}`,
    corners: undefined,
    sides: { [look]: { ...side, wallpaper: { ...wallpaper, still: side.base } } },
  }
}

function Wallpaper({ view, look }: { view: EditorView; look: Look }) {
  const { theme, rested, first } = view
  const picker = useRef<HTMLInputElement>(null)
  const [failed, setFailed] = useState<string>()
  const wallpaper = theme.sides[look]?.wallpaper
  const looks = LOOKS.filter((one) => theme.sides[one])
  const base = theme.sides[look]?.base

  const text = wallpaper?.kind === 'program' ? theme.programs[wallpaper.program] : undefined
  const shipped = programs()
  const own = (one: Theme) => {
    const wall =
      one.sides[look]?.wallpaper ?? one.sides.dark?.wallpaper ?? one.sides.light?.wallpaper
    if (!wall || wall.kind === 'colour') return undefined
    return wall.kind === 'picture'
      ? wall.picture
      : shipped.some((from) => programOf(from) === one.programs[wall.program])
        ? undefined
        : one.programs[wall.program]
  }
  /** What makes a wallpaper of the person's own that one: a picture's name, a program's text. */
  const its = own(first)
  const now = own(theme)

  const take = (from: Theme) => {
    const source = fileOf(from.source)
    const program = programOf(from)
    if (!source || program === undefined) return
    const name = `${from.id}.glsl`
    change((step) => ({
      file: withWallpaper(step.file, looks, (one) => {
        // Its still colour was made for its own page; without one it is this page's.
        const { still: _still, ...rest } = wallpaperIn(source, one) ?? {}
        return { ...rest, program: name }
      }),
      programs: { ...step.programs, [name]: program },
    }))
  }
  const back = () => {
    const source = fileOf(first.source)
    if (!source) return
    change((step) => ({
      file: withWallpaper(step.file, looks, (one) => wallpaperIn(source, one)),
      programs: { ...step.programs, ...first.programs },
      pictures: [...step.pictures, ...first.pictures],
    }))
  }
  const plain = () =>
    change((step) => ({
      file: withWallpaper(step.file, looks, (one): ThemeFile => ({
        color: theme.sides[one]?.base ?? base,
      })),
    }))
  const picture = async (chosen: File | undefined) => {
    if (!chosen) return
    setFailed(undefined)
    try {
      const blob = blobOf(await preparePicture(chosen))
      const version = `${Date.now()}`
      const name = `picture-${version}.${blob.type === 'image/webp' ? 'webp' : 'png'}`
      const mimeType = blob.type === 'image/webp' ? 'image/webp' : 'image/png'
      change((step) => ({
        file: withWallpaper(step.file, looks, () => ({ picture: name, shade: 50 })),
        pictures: [...step.pictures, { name, mimeType, bytes: blob.size, version }],
        blobs: new Map([...step.blobs, [name, blob]]),
      }))
    } catch (error) {
      setFailed(error instanceof PictureError ? error.message : 'That picture could not be opened.')
    }
  }

  return (
    <section className="yl-tune__group" aria-label="Wallpaper">
      <h3 className="yl-tune__title">Wallpaper</h3>
      <div className="yl-walls">
        <Wall label="Plain" on={!wallpaper || wallpaper.kind === 'colour'} onClick={plain}>
          <span className="yl-tp__wall" style={{ background: base }} />
        </Wall>
        {its !== undefined && (
          <Wall label="Its own" on={now === its} onClick={back}>
            <WallpaperPicture theme={first} look={first.sides[look] ? look : other(look)} />
          </Wall>
        )}
        {shipped.map((from) => {
          const shown = dressed(from, rested, look)
          return (
            shown && (
              <Wall
                key={from.id}
                label={from.name}
                on={text !== undefined && text === programOf(from)}
                onClick={() => take(from)}
              >
                {(over) => <WallpaperPicture theme={shown} look={look} moving={over} />}
              </Wall>
            )
          )
        })}
        <Wall
          label="Picture"
          on={wallpaper?.kind === 'picture' && now !== its}
          onClick={() => picker.current?.click()}
        >
          {wallpaper?.kind === 'picture' && now !== its ? (
            <WallpaperPicture theme={rested} look={look} />
          ) : (
            <span className="yl-walls__pick">
              <PhotoIcon size={16} />
            </span>
          )}
        </Wall>
      </div>
      <input
        ref={picker}
        type="file"
        accept={PICTURE_TYPES.join(',')}
        hidden
        aria-label="Wallpaper picture"
        onChange={(e) => {
          void picture(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {failed && (
        <p className="yl-tune__note" role="alert">
          {failed}
        </p>
      )}
      {wallpaper?.kind === 'program' &&
        wallpaper.sliders.map((slider) => (
          <Slide
            key={slider.name}
            {...slider}
            onChange={(value) =>
              change(
                (step) => ({
                  file: withWallpaperValue(step.file, look, { slider: slider.name, value }),
                }),
                `slider ${slider.name}`,
              )
            }
          />
        ))}
      {wallpaper && wallpaper.kind !== 'colour' && (
        <Slide
          label="Shade"
          value={wallpaper.shade}
          min={0}
          max={100}
          step={1}
          said={(value) => `${value} %`}
          onChange={(shade) =>
            change((step) => ({ file: withWallpaperValue(step.file, look, { shade }) }), 'shade')
          }
        />
      )}
    </section>
  )
}
const other = (look: Look): Look => (look === 'dark' ? 'light' : 'dark')
/** The page's policy lets nothing be fetched from a data address, so it is read by hand. */
function blobOf(url: string): Blob {
  const [head = '', data = ''] = url.split(',')
  const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png'
  return new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type })
}

function Wall({
  label,
  on,
  onClick,
  children,
}: {
  label: string
  on: boolean
  onClick: () => void
  children: ReactNode | ((over: boolean) => ReactNode)
}) {
  const [over, setOver] = useState(false)
  return (
    <button
      type="button"
      className="yl-walls__one"
      aria-pressed={on}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onClick={onClick}
    >
      <span className="yl-walls__frame">
        {typeof children === 'function' ? children(over) : children}
      </span>
      <span>{label}</span>
    </button>
  )
}
