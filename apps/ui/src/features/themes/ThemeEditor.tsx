/**
 * A theme being edited, beside the app and not over it: three colours, the corners, the fonts and
 * the wallpaper, for each look. The window next to it is the preview: everything is in it while it
 * is dragged (editor.ts), and nothing is kept until Save.
 */
import type { Theme, ThemeSide } from '@harness/contracts'
import { builtInThemes, paintOf, parseColour, hex, type ColourName } from '@harness/themes'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { ChoiceMenu, type Choice } from '../../ChoiceMenu'
import { FileIcon, MoreIcon, PhotoIcon, TrashIcon } from '../../icons'
import { ChevronIcon, CloseIcon } from '../../pages/NavIcons'
import { Segments } from '../../Settings'
import { holdLook, type Look } from '../../theme'
import { Tip } from '../../Tip'
import { PICTURE_TYPES, PictureError, preparePicture } from '../backdrop/picture'
import { inWords, Range, type RangeValue } from '../backdrop/Range'
import { bandSteps, css, homeColoursOf } from '../home/palette'
import { ColourField } from './ColourField'
import {
  change,
  closeEditor,
  discardEditor,
  endGroup,
  finishLeaving,
  leaveEditor,
  redo,
  saveEditor,
  stayInEditor,
  takeOutside,
  takeWallpaper,
  tryOn,
  turnTo,
  turnToScene,
  type Scene,
  undo,
  useEditor,
  type EditorView,
} from './editor'
import {
  fileOf,
  isRow,
  valueOf,
  wallpaperIn,
  withColour,
  withColours,
  withCorners,
  withFont,
  withGrain,
  withSeed,
  withWallpaper,
  withWallpaperValue,
  type Seed,
  type ThemeFile,
} from './file'
import { fontsHere } from './fonts'
import { takeThemeAway, useShownLook, useTheme } from './index'
import { openThemeFile } from './open'
import { coloursOfPicture } from './picture-colours'
import { problemSentence } from './problems'
import { themePicture } from './store'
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
/** What of the app is beside the editor. */
const SCENES: { id: Scene; label: string }[] = [
  { id: 'start', label: 'New chat' },
  { id: 'chat', label: 'Chat' },
  { id: 'code', label: 'Code' },
]
/** The colours a theme works out itself that somebody may want to set; the rest is in its file. */
const MORE = [
  { name: 'band-1', label: 'Band 1 (lowest)', scene: 'start' },
  { name: 'band-2', label: 'Band 2', scene: 'start' },
  { name: 'band-3', label: 'Band 3', scene: 'start' },
  { name: 'band-4', label: 'Band 4', scene: 'start' },
  { name: 'band-5', label: 'Band 5 (top)', scene: 'start' },
  { name: 'sidebar', label: 'Sidebar', scene: 'chat' },
  { name: 'bubble', label: 'Your messages', scene: 'chat' },
  { name: 'added', label: 'Added lines', scene: 'code' },
  { name: 'removed', label: 'Removed lines', scene: 'code' },
  { name: 'code-keyword', label: 'Code: keywords', scene: 'code' },
  { name: 'code-string', label: 'Code: strings', scene: 'code' },
  { name: 'code-number', label: 'Code: numbers', scene: 'code' },
  { name: 'code-type', label: 'Code: types', scene: 'code' },
] as const satisfies readonly { name: ColourName; label: string; scene: Scene }[]

/** The dots' slider: half their size at one end, three times at the other, and as they come in the
    middle, where the corners' slider has its own first value. */
const GRAINS = 8
const grainAt = (place: number) =>
  Math.round((1 + (place * (place < 0 ? 0.5 : 2)) / GRAINS) * 100) / 100
const placeOf = (grain: number) => Math.round(((grain - 1) * GRAINS) / (grain < 1 ? 0.5 : 2))

export default function Editor({
  onAsk,
}: {
  /** Starts a chat with these words in its box. */
  onAsk: (words: string) => void
}) {
  const view = useEditor()
  return view ? <Panel key={view.id} view={view} onAsk={onAsk} /> : null
}

function Panel({ view, onAsk }: { view: EditorView; onAsk: (words: string) => void }) {
  const { theme, file } = view
  const kept = useTheme(view.id)
  const shown = useShownLook()
  const look: Look = theme.sides[shown] ? shown : theme.sides.dark ? 'dark' : 'light'
  const [picking, setPicking] = useState<string>()
  const panel = useRef<HTMLElement>(null)

  // The app was turned to a look the theme does not have: what is edited comes back up.
  useEffect(() => {
    if (look !== shown) holdLook(look)
  }, [look, shown])
  // One that is back by itself comes while the person may be typing somewhere else: it leaves
  // them the keyboard.
  const resumed = useRef(view.resumed)
  useEffect(() => {
    if (!resumed.current) panel.current?.focus({ preventScroll: true })
  }, [])
  // The page under an example is inert, so a focus that was in it is nowhere: the switch takes it.
  const turn = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (view.scene === 'start') return
    const { activeElement: active, body } = document
    if (active && active !== body && !active.closest('[inert]')) return
    turn.current
      ?.querySelector<HTMLElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true })
  }, [view.scene])

  // Its keys go to what has the focus. A button that was pressed and can do no more (the last
  // Undo, Save) loses it, and one that is gone (the question's) has lost it: the panel takes it.
  const inside = useRef(false)
  useLayoutEffect(() => {
    const el = panel.current
    const focus = document.activeElement
    if (!el) return
    const lost =
      focus === document.body ? inside.current : el.contains(focus) && focus!.matches(':disabled')
    if (lost) el.focus({ preventScroll: true })
    inside.current = el.contains(document.activeElement)
  })

  const { leaving } = view
  /** What others read is the file, so it holds what is on the page first. */
  const saved = async () => !view.dirty || (await saveEditor())

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const key = e.key.toLowerCase()
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (leaving) stayInEditor()
      else if (picking) setPicking(undefined)
      else leaveEditor()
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
  const paint = paintOf(theme, look)
  const own = valueOf(file, look, 'colors')
  const bands = paint && homeColoursOf(paint.colours)
  const problem = problemSentence(
    theme,
    theme.problems.filter((one) => one.kind === 'error'),
  )
  const field = (id: string) => ({
    open: picking === `${look} ${id}`,
    onOpen: (on: boolean) => setPicking(on ? `${look} ${id}` : undefined),
  })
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
        <button
          type="button"
          className="nd-top__icon"
          aria-label="Close"
          onClick={() => leaveEditor()}
        >
          <CloseIcon size={14} />
          <Tip label="Close" keys="Esc" end />
        </button>
      </header>
      <p className="yl-tune__state" role="status">
        {view.fresh ? 'New, not saved yet' : view.dirty ? 'Changes not saved yet' : 'Saved'}
      </p>
      <div className="yl-tune__scene" ref={turn}>
        <Segments<Scene>
          label="Show the theme on"
          value={view.scene}
          onChange={(scene) => turnToScene(scene)}
          options={SCENES}
        />
      </div>

      {leaving && (
        <div
          className="yl-tune__leave"
          role="dialog"
          aria-label={view.fresh ? 'Keep this theme?' : 'Save your changes?'}
        >
          <p>{view.fresh ? `Keep “${theme.name}”?` : 'Save your changes?'}</p>
          <button
            type="button"
            className="yl-set__btn"
            data-ink=""
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
            disabled={view.busy}
            onClick={() => void finishLeaving(true)}
          >
            Save
          </button>
          <button type="button" className="yl-set__btn" onClick={() => void finishLeaving(false)}>
            Discard
          </button>
          <button type="button" className="yl-set__btn" onClick={stayInEditor}>
            Keep editing
          </button>
        </div>
      )}

      <div className="yl-tune__body">
        {side && (
          <section className="yl-tune__group" aria-label="Colours">
            <div className="yl-tune__row">
              <span>Look</span>
              <Segments<Look>
                label="Look"
                value={look}
                onChange={turnTo}
                options={LOOKS.map((id) => {
                  const name = id === 'dark' ? 'Dark' : 'Light'
                  return { id, label: theme.sides[id] ? name : `Add ${name.toLowerCase()}` }
                })}
              />
            </div>
            {SEEDS.map(({ seed, label }) => (
              <ColourField
                key={`${look} ${seed}`}
                label={label}
                value={side[seed]}
                note={
                  <Moved
                    chosen={side[seed]}
                    drawn={paint?.colours[seed]}
                    onTake={(now) =>
                      change((step) => ({ file: withSeed(step.file, look, seed, now) }))
                    }
                  />
                }
                {...field(seed)}
                onChange={(colour) => {
                  // The accent is most to be seen in the bands, the words in a chat.
                  if (seed !== 'base') turnToScene(seed === 'text' ? 'chat' : 'start', true)
                  change((step) => ({ file: withSeed(step.file, look, seed, colour) }), seed)
                }}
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
            first={1}
            said={(value) => (value === 0 ? 'Square' : `${Math.round(value * 100)} %`)}
            onChange={(value) =>
              change((step) => ({ file: withCorners(step.file, value) }), 'corners')
            }
          />
          <Slide
            label="Dots"
            value={placeOf(theme.grain ?? 1)}
            min={-GRAINS}
            max={GRAINS}
            step={1}
            first={0}
            said={(place) => `${Math.round(grainAt(place) * 100)} %`}
            onChange={(place) => {
              turnToScene('start', true)
              change((step) => ({ file: withGrain(step.file, grainAt(place)) }), 'grain')
            }}
          />
          <FontRow kind="interface" label="Font" name={theme.fonts.interface} />
          <FontRow kind="code" label="Code font" name={theme.fonts.code} />
        </section>

        <Wallpaper view={view} look={look} />

        {/* Last: opened, they are a long list, and nothing is pushed out of sight by it. */}
        {paint && bands && (
          <details className="yl-tune__more">
            <summary>
              <span>More colours</span>
              <ChevronIcon size={12} />
            </summary>
            {MORE.map(({ name, label, scene }) => {
              const chosen = isRow(own) ? own[name] : undefined
              const band = name.startsWith('band-') ? Number(name.slice(5)) - 1 : undefined
              const put = (colour: string | undefined, group?: string) =>
                change((step) => ({ file: withColour(step.file, look, name, colour) }), group)
              return (
                <ColourField
                  key={`${look} ${name}`}
                  label={label}
                  value={hex({ ...parseColour(paint.colours[name])!, a: 1 })}
                  under={band === undefined ? undefined : css(bandSteps(bands, band)[0]!)}
                  note={
                    typeof chosen === 'string' && (
                      <Moved chosen={chosen} drawn={paint.colours[name]} onTake={put} />
                    )
                  }
                  {...field(name)}
                  onChange={(colour) => {
                    turnToScene(scene, true)
                    put(colour, name)
                  }}
                  onClear={chosen === undefined ? undefined : () => put(undefined)}
                />
              )
            })}
          </details>
        )}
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
        <div className="yl-tune__ask">
          <button
            type="button"
            className="yl-set__btn"
            onClick={() =>
              void saved().then((ok) => {
                if (ok) onAsk(`Help me with my theme “${theme.name}”. I would like it to `)
              })
            }
          >
            Ask an agent
          </button>
          <More
            onOpen={() =>
              void saved().then((ok) => {
                if (ok && kept) void openThemeFile(kept)
              })
            }
            onDelete={() => {
              if (view.fresh) return void discardEditor()
              if (!kept) return
              closeEditor()
              void takeThemeAway(kept)
            }}
          />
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
      </footer>
    </aside>
  )
}

/** What is needed once in a while, out of the way of Save. */
function More({ onOpen, onDelete }: { onOpen: () => void; onDelete: () => void }) {
  const [menu, setMenu] = useState<{ open: boolean; keys: boolean }>()
  const anchor = useRef<HTMLButtonElement>(null)
  const ways = [
    { id: 'open', label: 'Open file', icon: <FileIcon />, run: onOpen },
    { id: 'delete', label: 'Delete', icon: <TrashIcon />, run: onDelete },
  ]
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="yl-set__btn"
        data-icon=""
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={menu?.open ?? false}
        onClick={(e) => setMenu({ open: true, keys: e.detail === 0 })}
      >
        <MoreIcon size={14} />
      </button>
      {menu && (
        <ChoiceMenu
          open={menu.open}
          fromKeys={menu.keys}
          anchor={anchor}
          label="More"
          width={168}
          choices={ways}
          value=""
          onPick={(id) => ways.find((way) => way.id === id)?.run()}
          onClose={() => setMenu((was) => was && { ...was, open: false })}
        />
      )}
    </>
  )
}

/** Its name, which is also where it is renamed. */
function NameField({ name, written }: { name: string; written: unknown }) {
  const text = typeof written === 'string' ? written : name
  return (
    <label className="yl-tune__name">
      <input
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
    </label>
  )
}

/** A colour that could not be read as it was chosen is drawn a little different: which, and a way to take that one. */
function Moved({
  chosen: chosenIn,
  drawn: drawnIn,
  onTake,
}: {
  chosen: string | undefined
  drawn: string | undefined
  onTake: (colour: string) => void
}) {
  const chosen = parseColour(chosenIn)
  const drawn = parseColour(drawnIn)
  const now = drawn && hex({ ...drawn, a: 1 })
  if (!chosen || !now || now === hex({ ...chosen, a: 1 })) return null
  return (
    <p className="yl-col__note">
      {`Hard to read here, so it is shown as ${now}. `}
      <button type="button" onClick={() => onTake(now)}>
        Use that
      </button>
    </p>
  )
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
  said,
  first,
  onChange,
  ...at
}: RangeValue & {
  label: string
  first?: number | undefined
  said?: (value: number) => string
  onChange: (value: number) => void
}) {
  return (
    <div className="yl-tune__row yl-bg__slide">
      <span>{label}</span>
      <Range {...at} label={label} first={first} said={said?.(at.value)} onChange={onChange} />
      <span className="yl-bg__value">{said?.(at.value) ?? inWords(at)}</span>
    </div>
  )
}

/** A font of this computer, or the app's own. The one pointed at is tried on the whole window. */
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
    { id: '', label: 'Default', font: kind === 'code' ? 'Geist Mono Variable' : 'Inter Variable' },
    ...[...mine, ...fonts].map((one) => ({ id: one.name, label: one.label, font: one.name })),
  ]
  const chosen = choices.find((one) => one.id === (name ?? ''))
  return (
    <div className="yl-tune__row">
      <span>{label}</span>
      <button
        ref={anchor}
        type="button"
        className="yl-tune__pick"
        aria-label={`${label}: ${chosen?.label ?? ''}`}
        aria-haspopup="dialog"
        aria-expanded={menu?.open ?? false}
        onClick={(e) => setMenu({ open: true, keys: e.detail === 0 })}
      >
        <span style={chosen?.font ? { fontFamily: `"${chosen.font}"` } : undefined}>
          {chosen?.label}
        </span>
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
          onPoint={(id) =>
            tryOn(
              id === null
                ? undefined
                : (step) => ({ file: withFont(step.file, kind, id || undefined) }),
            )
          }
          onPick={(id) => {
            turnToScene(kind === 'code' ? 'code' : 'chat', true)
            change((step) => ({ file: withFont(step.file, kind, id || undefined) }))
          }}
          onClose={() => setMenu((was) => was && { ...was, open: false })}
        />
      )}
    </div>
  )
}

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

  const back = () => {
    const source = fileOf(first.source)
    if (!source) return
    change((step) => ({
      file: withWallpaper(step.file, looks, (one) => wallpaperIn(source, one)),
      programs: { ...step.programs, ...first.programs },
      pictures: [...step.pictures, ...first.pictures],
    }))
  }
  /** A wallpaper is seen on the New chat page. */
  const put = (what: () => void) => {
    turnToScene('start', true)
    what()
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
      turnToScene('start', true)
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

  /** The theme of the app whose wallpaper this is, while its colours are not the ones used. */
  const from = shipped.find((one) => text !== undefined && programOf(one) === text)
  const model = from?.sides[look]
  const mine = theme.sides[look]
  const differs =
    wallpaper?.kind === 'picture' ||
    (model && mine && SEEDS.some(({ seed }) => model[seed] !== mine[seed]))
  /** The colours that go with the wallpaper, for every look, as one step. */
  const dress = async () => {
    setFailed(undefined)
    try {
      const found: Partial<Record<Look, Pick<ThemeSide, 'base' | 'text' | 'accent' | 'colours'>>> =
        {}
      for (const one of looks) {
        const wall = theme.sides[one]?.wallpaper
        const theirs = from?.sides[one]
        if (theirs) found[one] = theirs
        else if (wall?.kind === 'picture')
          found[one] = {
            ...(await coloursOfPicture(await themePicture(theme.id, wall.picture), one)),
            colours: {},
          }
      }
      change((step) => ({
        file: looks.reduce((file, one) => {
          const colours = found[one]
          return colours ? withColours(file, one, colours) : file
        }, step.file),
      }))
    } catch {
      setFailed('The colours of that picture could not be read.')
    }
  }

  return (
    <section className="yl-tune__group" aria-label="Wallpaper">
      <h3 className="yl-tune__title">Wallpaper</h3>
      <div className="yl-walls">
        <Wall
          label="Plain"
          on={!wallpaper || wallpaper.kind === 'colour'}
          onClick={() => put(plain)}
        >
          <span className="yl-tp__wall" style={{ background: base }} />
        </Wall>
        {its !== undefined && (
          <Wall label="Its own" on={now === its} onClick={() => put(back)}>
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
                // Drawn to stand behind the bands: too faint for a picture as small as this.
                faint={isFaint(from, look)}
                on={text !== undefined && text === programOf(from)}
                onClick={() => put(() => takeWallpaper(from))}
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
      {differs && (
        <button type="button" className="yl-set__btn yl-walls__dress" onClick={() => void dress()}>
          Use its colours
        </button>
      )}
      {wallpaper && wallpaper.kind !== 'colour' && (
        <div className="yl-tune__row">
          <span>On New chat</span>
          <Segments<'wallpaper' | 'bands'>
            label="On New chat"
            value={wallpaper.leads === false ? 'bands' : 'wallpaper'}
            onChange={(next) => {
              turnToScene('start', true)
              change((step) => ({
                file: withWallpaperValue(step.file, look, { leads: next === 'wallpaper' }),
              }))
            }}
            options={[
              { id: 'wallpaper', label: 'Shown' },
              { id: 'bands', label: 'Hidden' },
            ]}
          />
        </div>
      )}
      {wallpaper?.kind === 'program' &&
        wallpaper.sliders.map(({ name, label, value, min, max, step }) => (
          <Slide
            key={name}
            {...{ label, value, min, max, step }}
            first={sliderFirst(from ?? first, look, name)}
            onChange={(next) =>
              change(
                (step) => ({
                  file: withWallpaperValue(step.file, look, { slider: name, value: next }),
                }),
                `slider ${name}`,
              )
            }
          />
        ))}
      {wallpaper && wallpaper.kind !== 'colour' && (
        <Slide
          label={look === 'dark' ? 'Darken' : 'Lighten'}
          value={wallpaper.shade}
          min={0}
          max={100}
          step={1}
          onChange={(shade) =>
            change((step) => ({ file: withWallpaperValue(step.file, look, { shade }) }), 'shade')
          }
        />
      )}
    </section>
  )
}
/** Where a slider stands in the theme the wallpaper is from. */
function sliderFirst(from: Theme, look: Look, name: string): number | undefined {
  const wall = (from.sides[look] ?? from.sides.dark ?? from.sides.light)?.wallpaper
  return wall?.kind === 'program' ? wall.sliders.find((one) => one.name === name)?.value : undefined
}
const other = (look: Look): Look => (look === 'dark' ? 'light' : 'dark')
const isFaint = (from: Theme, look: Look) => {
  const wall = (from.sides[look] ?? from.sides.dark ?? from.sides.light)?.wallpaper
  return wall !== undefined && wall.kind !== 'colour' && wall.leads === false
}
/** The page's policy lets nothing be fetched from a data address, so it is read by hand. */
function blobOf(url: string): Blob {
  const [head = '', data = ''] = url.split(',')
  const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png'
  return new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type })
}

function Wall({
  label,
  on,
  faint,
  onClick,
  children,
}: {
  label: string
  on: boolean
  faint?: boolean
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
      <span className="yl-walls__frame" data-faint={faint || undefined} title={label}>
        {typeof children === 'function' ? children(over) : children}
      </span>
      <span>{label}</span>
    </button>
  )
}
