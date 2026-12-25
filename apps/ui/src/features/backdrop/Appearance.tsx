import {
  lazy,
  Suspense,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { Gliding } from '../../Gliding'
import { PhotoIcon } from '../../icons'
import { Heading, Segments, Toggle } from '../../Settings'
import { ChevronIcon } from '../../pages/NavIcons'
import { SwapText } from '../../pages/SwapText'
import {
  BACKDROP_PRESETS,
  DEFAULT_BACKDROP,
  DIRECTIONAL,
  presetOf,
  sameBackdrop,
  setBackdrop,
  shownSource,
  useBackdrop,
  type BackdropColour,
  type BackdropConfig,
  type BackdropSource,
  type BackdropPattern,
  type BackdropStyle,
  type BackdropEffect as EffectKind,
  type GradientLook,
  type SceneId,
  GRADIENT_CHOICES,
  SCENE_IDS,
} from './config'
import {
  PictureError,
  PICTURE_TYPES,
  preparePicture,
  savePicture,
  setPictureLook,
  useKeptPicture,
  usePictureLook,
} from './picture'
import { HomeBackdrop } from './home'
import { usePictureUrl } from './PictureBackdrop'
import { inWords, Range } from './Range'
import { SCENES } from './scenes'
import gradientDark from '../../assets/backdrop/gradient-dark-small.webp'
import gradientLight from '../../assets/backdrop/gradient-light-small.webp'
import patternDark from '../../assets/backdrop/pattern-dark-small.webp'
import patternLight from '../../assets/backdrop/pattern-light-small.webp'
import {
  resetSliders,
  setOwnBackground,
  setSlider,
  useShownLook,
  useSliderValues,
  useThemeProblems,
  useThemeWallpaper,
} from '../themes'

/** The field's code (the engine and its worker) loads once the background is on, not with Settings. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))

/** Background settings apply immediately. Only the active preview needs a canvas. */
export function Appearance() {
  const cfg = useBackdrop()
  const { theme, wallpaper, own, used } = useThemeWallpaper()
  const moved = useMovedSliders()
  const stoppedFor = useStoppedWallpaper()
  const source = used ? 'theme' : shownSource(cfg)
  const differs = own || moved || !sameBackdrop(cfg, DEFAULT_BACKDROP)
  const effect = source === 'gradient' && cfg.effect === 'drift' ? 'none' : cfg.effect
  const { picture } = useKeptPicture()
  const shown = source !== 'off' && (source !== 'picture' || picture !== undefined)
  /** What moves by itself; a picture only drifts when it is told to. */
  const moves =
    source === 'scene' ||
    source === 'gradient' ||
    source === 'pattern' ||
    (source === 'theme' && wallpaper?.kind === 'program') ||
    (source === 'picture' && shown && effect === 'drift')
  const quietly = shown && !(source === 'theme' && wallpaper?.kind === 'colour')
  const choose = (next: Choice) => {
    setOwnBackground(next !== 'theme')
    // The background of one's own stays as it was: the themes it was chosen for still have it.
    if (next === 'theme') return
    if (isScene(next)) setBackdrop({ source: 'scene', scene: next })
    else if (next === 'pattern' && cfg.amount <= 0)
      setBackdrop({ source: next, amount: DEFAULT_BACKDROP.amount })
    else setBackdrop({ source: next })
  }
  return (
    <>
      <Heading title="New chat page">
        {differs && (
          <button
            className="yl-set__btn"
            onClick={() => {
              setOwnBackground(false)
              resetSliders(theme.id)
              setBackdrop(DEFAULT_BACKDROP)
            }}
          >
            Reset
          </button>
        )}
      </Heading>
      <div className="yl-set__sheet">
        <Gliding
          className="yl-set__card yl-bg__card"
          of={[source, shown, moves, quietly, effect !== 'none'].join(' ')}
        >
          {source === 'pattern' ? <Preview cfg={cfg} /> : <PagePreview />}
          <Choices
            value={source === 'scene' ? cfg.scene : source}
            theme={wallpaper?.still}
            onChange={choose}
          />
          {source === 'theme' && (
            <>
              {stoppedFor && <p className="yl-bg__hint">{stoppedFor}</p>}
              <ThemeSliders />
            </>
          )}
          {source === 'gradient' && (
            <Row label="Position">
              <Segments<GradientLook>
                label="Position"
                value={cfg.look}
                onChange={(look) => setBackdrop({ look })}
                options={[...GRADIENT_CHOICES]}
              />
            </Row>
          )}
          {source === 'picture' && <PictureRows />}
          {shown && (source === 'gradient' || source === 'picture') && (
            <Row label="Effect">
              <Segments<EffectKind>
                label="Effect"
                // The gradient moves by itself (Motion); Drift is for a picture.
                value={effect}
                onChange={(effect) => setBackdrop({ effect })}
                options={[
                  { id: 'none', label: 'None' },
                  { id: 'grain', label: 'Grain' },
                  { id: 'dither', label: 'Dither' },
                  ...(source === 'picture' ? [{ id: 'drift' as const, label: 'Drift' }] : []),
                ]}
              />
            </Row>
          )}
          {shown && (source === 'gradient' || source === 'picture') && effect !== 'none' && (
            <Slider
              label="Effect amount"
              value={cfg.effectAmount}
              first={DEFAULT_BACKDROP.effectAmount}
              onChange={(effectAmount) => setBackdrop({ effectAmount })}
            />
          )}
          {source === 'pattern' && <Presets cfg={cfg} />}
          {/* The same two for every background, in the same place. */}
          {moves && (
            <Toggle
              label="Motion"
              detail={
                source === 'gradient' || (source === 'scene' && SCENES[cfg.scene].answers)
                  ? 'The background moves slowly, and shows when an agent starts or finishes.'
                  : 'The background moves while the New chat page is open.'
              }
              on={!cfg.still}
              onChange={(moving) => setBackdrop({ still: !moving })}
            />
          )}
          {quietly && (
            <Toggle
              label="Behind chats"
              detail="A faint version of the background shows behind every chat."
              on={cfg.behindChats}
              onChange={(behindChats) => setBackdrop({ behindChats })}
            />
          )}
          {source === 'pattern' && <FineTuning cfg={cfg} />}
        </Gliding>
      </div>
    </>
  )
}

/** Every part of the pattern by itself, folded away: a preset is all most people want. */
function FineTuning({ cfg }: { cfg: BackdropConfig }) {
  return (
    <details className="yl-bg__fine">
      <summary className="yl-set__option">
        <span className="yl-set__label">Fine tuning</span>
        <ChevronIcon size={14} />
      </summary>
      <Row label="Pattern">
        <Segments<BackdropPattern>
          label="Pattern"
          value={cfg.pattern}
          onChange={(pattern) => setBackdrop({ pattern })}
          options={[
            { id: 'streaks', label: 'Streaks' },
            { id: 'tubes', label: 'Tubes' },
            { id: 'tiles', label: 'Tiles' },
            { id: 'aurora', label: 'Aurora' },
          ]}
        />
      </Row>
      <Row label="Style">
        <Segments<BackdropStyle>
          label="Style"
          value={cfg.style}
          onChange={(style) => setBackdrop({ style })}
          options={[
            { id: 'dither', label: 'Dither' },
            { id: 'ascii', label: 'Letters' },
            { id: 'halftone', label: 'Halftone' },
            { id: 'soft', label: 'Soft' },
          ]}
        />
      </Row>
      <Row label="Color">
        <Segments<BackdropColour>
          label="Color"
          value={cfg.colour}
          onChange={(colour) => setBackdrop({ colour })}
          options={[
            { id: 'theme', label: 'Theme' },
            { id: 'ember', label: 'Ember' },
            { id: 'iris', label: 'Iris' },
            { id: 'mint', label: 'Mint' },
            { id: 'forest', label: 'Forest' },
            { id: 'spectrum', label: 'Spectrum' },
            { id: 'mono', label: 'Mono' },
            { id: 'custom', label: 'Custom' },
          ]}
        />
      </Row>
      {cfg.colour === 'custom' && (
        <Stepper
          label="Hue"
          value={cfg.hue}
          max={360}
          step={15}
          unit="°"
          onChange={(hue) => setBackdrop({ hue })}
        />
      )}
      {cfg.colour === 'custom' && (
        <Stepper
          label="Saturation"
          value={cfg.saturation}
          onChange={(saturation) => setBackdrop({ saturation })}
        />
      )}
      <Stepper
        label="Amount"
        value={cfg.amount}
        onChange={(amount) => setBackdrop(amount > 0 ? { amount } : { source: 'off' })}
      />
      <Stepper label="Reach" value={cfg.reach} onChange={(reach) => setBackdrop({ reach })} />
      <Stepper label="Detail" value={cfg.detail} onChange={(detail) => setBackdrop({ detail })} />
      <Stepper label="Speed" value={cfg.speed} onChange={(speed) => setBackdrop({ speed })} />
      {DIRECTIONAL.includes(cfg.pattern) && (
        <Stepper
          label="Angle"
          value={cfg.angle}
          max={180}
          step={15}
          unit="°"
          onChange={(angle) => setBackdrop({ angle })}
        />
      )}
      <Toggle
        label="Follow the pointer"
        detail="The light leans toward the pointer and trails it."
        on={cfg.react}
        onChange={(react) => setBackdrop({ react })}
      />
    </details>
  )
}

/** The section's mark in Settings' list: a few cells of the dither. */
export function AppearanceNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="1.75" y="1.75" width="5.5" height="5.5" rx="1.5" />
      <rect x="8.75" y="8.75" width="5.5" height="5.5" rx="1.5" />
      <rect x="9.5" y="2.5" width="4" height="4" rx="1.25" opacity="0.5" />
      <rect x="2.5" y="9.5" width="4" height="4" rx="1.25" opacity="0.5" />
    </svg>
  )
}

type Choice = SceneId | Exclude<BackdropSource, 'scene'> | 'theme'
const isScene = (choice: Choice): choice is SceneId => SCENE_IDS.some((id) => id === choice)

/** Nothing behind the page. */
const OffMark = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" aria-hidden>
    <circle cx="9" cy="9" r="6.25" strokeWidth="1.5" />
    <path d="m4.7 13.3 8.6-8.6" strokeWidth="1.5" />
  </svg>
)

/** What the Pattern tile's picture shows, to draw it in another colour (a swatch adds half again). */
const patternTile = (dark: boolean): BackdropConfig => ({
  ...DEFAULT_BACKDROP,
  source: 'pattern',
  amount: dark ? 37 : 53,
  detail: 80,
  reach: 100,
  focus: { x: 0.72, y: 0.78 },
})

/** Every background as a small picture of itself, one to choose. */
function Choices({
  value,
  theme,
  onChange,
}: {
  value: Choice
  /** The still colour of the theme's wallpaper, where it brings one. */
  theme: string | undefined
  onChange: (next: Choice) => void
}) {
  const look = useShownLook()
  const own = usePictureUrl()
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const picture = (src: string) => <img src={src} alt="" draggable={false} />
  const dark = look === 'dark'
  const { colour, hue, saturation } = useBackdrop()
  const choices: { id: Choice; name: string; shows?: ReactNode; ground?: string }[] = [
    ...(theme === undefined ? [] : [{ id: 'theme' as const, name: 'Theme', ground: theme }]),
    ...SCENE_IDS.map((id) => ({
      id,
      name: SCENES[id].name,
      shows: picture(SCENES[id].small[look]),
    })),
    { id: 'gradient', name: 'Gradient', shows: picture(dark ? gradientDark : gradientLight) },
    colour === DEFAULT_BACKDROP.colour
      ? { id: 'pattern', name: 'Pattern', shows: picture(dark ? patternDark : patternLight) }
      : {
          id: 'pattern',
          name: 'Pattern',
          shows: (
            <Suspense fallback={null}>
              <Backdrop
                surface="swatch"
                config={{ ...patternTile(dark), colour, hue, saturation }}
              />
            </Suspense>
          ),
          ground: 'var(--nd-main-bg)',
        },
    { id: 'picture', name: 'Picture', shows: own ? picture(own) : <PhotoIcon size={18} /> },
    { id: 'off', name: 'Off', shows: <OffMark /> },
  ]
  const at = Math.max(
    0,
    choices.findIndex((one) => one.id === value),
  )
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    // As many as stand in the first row now: a narrow page has fewer beside each other.
    const top = refs.current[0]?.offsetTop
    const row = refs.current.filter((tile) => tile?.offsetTop === top).length
    const step = { ArrowRight: 1, ArrowDown: row, ArrowLeft: -1, ArrowUp: -row }[e.key]
    if (!step) return
    e.preventDefault()
    const next = choices[(at + step + choices.length) % choices.length]!
    onChange(next.id)
    refs.current[choices.indexOf(next)]?.focus()
  }
  return (
    <div className="yl-bg__looks" role="radiogroup" aria-label="Background" onKeyDown={key}>
      {choices.map((one, i) => (
        <button
          key={one.id}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={i === at}
          tabIndex={i === at ? 0 : -1}
          className="yl-bg__look"
          onClick={() => onChange(one.id)}
        >
          <span
            className="yl-bg__look-picture"
            data-plain={one.id === 'off' || (one.id === 'picture' && !own) || undefined}
            style={one.ground === undefined ? undefined : { background: one.ground }}
          >
            {one.shows}
          </span>
          <span>{one.name}</span>
        </button>
      ))}
    </div>
  )
}

/** A setting with a control at its end (not a button itself, so it has no hover card). */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="yl-set__option">
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
      </span>
      {children}
    </div>
  )
}

/** A number from 0 to `max` in steps, as the menus' `- value +` pill. */
function Stepper({
  label,
  value,
  onChange,
  max = 100,
  step = 5,
  unit = '',
}: {
  label: string
  value: number
  onChange: (value: number) => void
  max?: number
  step?: number
  unit?: string
}) {
  const [dir, setDir] = useState<1 | -1>(1)
  const by = (d: 1 | -1) => {
    // Off the grid (a preset's 22): the first step lands on it.
    const next =
      d > 0 ? Math.floor(value / step) * step + step : Math.ceil(value / step) * step - step
    setDir(d)
    onChange(Math.min(max, Math.max(0, next)))
  }
  return (
    <div className="yl-set__option" role="group" aria-label={label}>
      <span className="yl-set__words">
        <span className="yl-set__label">{label}</span>
      </span>
      <span className="yl-cm__pill yl-cm__step yl-bg__step">
        <button
          className="yl-cm__step-btn yl-hov"
          aria-label={`Less ${label.toLowerCase()}`}
          disabled={value <= 0}
          onClick={() => by(-1)}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 5h6" />
          </svg>
        </button>
        <span className="yl-bg__value" aria-live="polite">
          <SwapText text={`${value}${unit}`} dir={dir} />
        </span>
        <button
          className="yl-cm__step-btn yl-hov"
          aria-label={`More ${label.toLowerCase()}`}
          disabled={value >= max}
          onClick={() => by(1)}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <path d="M2 5h6M5 2v6" />
          </svg>
        </button>
      </span>
    </div>
  )
}

// ── preview ──

const NUDGE = 0.02

/**
 * The New chat page in miniature over the real field. The focus point is a handle: drag it (or
 * press on the page), arrow keys move it, Enter or a double-click centres it. Shown while the
 * light gathers somewhere (reach under 100).
 */
function Preview({ cfg }: { cfg: BackdropConfig }) {
  const stage = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const [dragging, setDragging] = useState(false)
  const showFocus = cfg.reach < 100

  const moveTo = (e: { clientX: number; clientY: number }) => {
    const r = stage.current?.getBoundingClientRect()
    if (!r?.width || !r.height) return
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    setBackdrop({ focus: { x, y } })
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!showFocus || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    handle.current?.focus({ preventScroll: true })
    moveTo(e)
  }

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? NUDGE * 5 : NUDGE
    const d = (
      {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      } as Record<string, [number, number]>
    )[e.key]
    if (d) {
      e.preventDefault()
      setBackdrop({ focus: { x: cfg.focus.x + d[0], y: cfg.focus.y + d[1] } })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      setBackdrop({ focus: { x: 0.5, y: 0.5 } })
    }
  }

  return (
    <div
      ref={stage}
      className="yl-bg__preview yl-bg__preview--live"
      data-focusable={showFocus || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => dragging && moveTo(e)}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => showFocus && setBackdrop({ focus: { x: 0.5, y: 0.5 } })}
    >
      <Suspense fallback={null}>
        <Backdrop surface="preview" config={cfg} />
      </Suspense>
      <PageMini />
      {showFocus && <span className="yl-bg__drag">Drag to move the light</span>}
      {showFocus && (
        <button
          ref={handle}
          type="button"
          className="yl-bg__focus"
          data-dragging={dragging || undefined}
          // Kept whole inside the page at its edges.
          style={{
            left: `clamp(10px, ${cfg.focus.x * 100}%, calc(100% - 10px))`,
            top: `clamp(10px, ${cfg.focus.y * 100}%, calc(100% - 10px))`,
          }}
          aria-label="Focus point"
          aria-description={`${Math.round(cfg.focus.x * 100)}% across, ${Math.round(cfg.focus.y * 100)}% down`}
          onKeyDown={onKey}
          onPointerDown={(e) => e.preventDefault()}
        />
      )}
    </div>
  )
}

// ── presets ──

function Presets({ cfg }: { cfg: BackdropConfig }) {
  return (
    <div className="yl-bg__presets" role="radiogroup" aria-label="Presets">
      {BACKDROP_PRESETS.map((p) => {
        const on = presetOf(cfg)?.id === p.id
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            className="yl-bg__preset"
            onClick={() =>
              setBackdrop({
                ...p.config,
                // The look, the effect and the two switches aren't part of a preset.
                look: cfg.look,
                still: cfg.still,
                behindChats: cfg.behindChats,
                effect: cfg.effect,
                effectAmount: cfg.effectAmount,
              })
            }
          >
            <span className="yl-bg__swatch">
              <Suspense fallback={null}>
                <Backdrop surface="swatch" config={p.config} />
              </Suspense>
            </span>
            <span className="yl-bg__preset-name">{p.name}</span>
          </button>
        )
      })}
    </div>
  )
}

// ── picture ──

/**
 * The user's own picture (picture.ts), while Picture is the chosen background: the way to choose,
 * change or remove it, and how strongly and how blurred it shows. Nothing is drawn until one is
 * chosen.
 */
function PictureRows() {
  const { picture } = useKeptPicture()
  const look = usePictureLook()
  const picker = useRef<HTMLInputElement>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)

  const take = async (file: File | undefined) => {
    if (!file) return
    setProblem(null)
    setBusy(true)
    try {
      savePicture(await preparePicture(file))
      setBackdrop({ source: 'picture' })
    } catch (error) {
      setProblem(
        error instanceof PictureError ? error.message : 'That picture could not be opened.',
      )
    } finally {
      setBusy(false)
    }
  }

  const file = (
    <input
      ref={picker}
      type="file"
      accept={PICTURE_TYPES.join(',')}
      hidden
      aria-label="Background picture"
      onChange={(e) => {
        void take(e.target.files?.[0])
        e.target.value = ''
      }}
    />
  )

  // Nothing to set until there is one: the whole card is the place to put it.
  if (!picture)
    return (
      <>
        <button
          type="button"
          className="yl-bg__drop"
          data-over={over || undefined}
          disabled={busy}
          onClick={() => picker.current?.click()}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setOver(true)
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setOver(false)
            void take(e.dataTransfer.files[0])
          }}
        >
          <PhotoIcon size={20} />
          <span className="yl-set__label">Drop a picture here, or choose one</span>
          <span className="yl-set__about" role={problem ? 'alert' : undefined}>
            {problem ?? 'PNG, JPEG or WebP, up to 50 MB.'}
          </span>
        </button>
        {file}
      </>
    )

  return (
    <>
      <div className="yl-set__option">
        <span className="yl-set__words">
          <span className="yl-set__label">Your picture</span>
          <span className="yl-set__about" role={problem ? 'alert' : undefined}>
            {problem ?? 'PNG, JPEG or WebP, up to 50 MB.'}
          </span>
        </span>
        <span className="yl-bg__actions">
          <button
            type="button"
            className="yl-set__btn"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            Change…
          </button>
          <button
            type="button"
            className="yl-set__btn"
            disabled={busy}
            onClick={() => {
              setProblem(null)
              savePicture(null)
              setBackdrop({ source: 'off' })
            }}
          >
            Remove
          </button>
        </span>
      </div>
      <Slider
        label="Picture brightness"
        value={look.amount}
        onChange={(amount) => setPictureLook({ amount })}
      />
      <Slider
        label="Picture blur"
        value={look.blur}
        onChange={(blur) => setPictureLook({ blur })}
      />
      {file}
    </>
  )
}

// ── the live result and the sliders ──

/** Why the theme's wallpaper is not drawn, in a sentence; nothing while it is. */
function useStoppedWallpaper(): string | undefined {
  const { wallpaper } = useThemeWallpaper()
  const problems = useThemeProblems()
  if (!wallpaper || wallpaper.kind === 'colour') return undefined
  const file = wallpaper.kind === 'program' ? wallpaper.program : wallpaper.picture
  const found = problems.find((one) => one.kind === 'error' && one.file === file)
  // A mistake in a line is for whoever writes the program; the person hears what it means.
  return found?.key === undefined
    ? found?.reason
    : 'Your theme’s wallpaper has a mistake in it, so its plain color is shown.'
}

/** Whether the person moved a slider of the theme on the page. */
function useMovedSliders(): boolean {
  const { theme, wallpaper } = useThemeWallpaper()
  const values = useSliderValues(theme, useShownLook())
  return (
    wallpaper?.kind === 'program' &&
    wallpaper.sliders.some((one) => (values[one.name] ?? one.value) !== one.value)
  )
}

/** The numbers a theme's wallpaper program lets people move. */
function ThemeSliders() {
  const { theme, wallpaper } = useThemeWallpaper()
  const values = useSliderValues(theme, useShownLook())
  if (wallpaper?.kind !== 'program') return null
  return wallpaper.sliders.map((one) => (
    <Slider
      key={one.name}
      label={one.label}
      value={values[one.name] ?? one.value}
      min={one.min}
      max={one.max}
      step={one.step}
      first={one.value}
      onChange={(value) => setSlider(theme.id, one.name, value === one.value ? undefined : value)}
    />
  ))
}

/** The New chat page in small over the background as it is now; another one comes in a soft fade. */
function PagePreview() {
  return (
    <div className="yl-bg__preview yl-bg__preview--live" aria-hidden>
      <HomeBackdrop miniature />
      <PageMini />
    </div>
  )
}

/** The page's sentence and its prompt bar, drawn. */
function PageMini() {
  return (
    <div className="yl-bg__page" aria-hidden>
      <span>What are we building?</span>
      <i />
    </div>
  )
}

/** A continuous value, 0-100 unless told: a slider with its number beside it. */
function Slider({
  label,
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  first,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  first?: number
}) {
  const at = { value, min, max, step }
  return (
    <div className="yl-set__option">
      <span className="yl-set__label">{label}</span>
      <span className="yl-bg__slide">
        <Range {...at} label={label} first={first} onChange={onChange} />
        <span className="yl-bg__value">{inWords(at)}</span>
      </span>
    </div>
  )
}
