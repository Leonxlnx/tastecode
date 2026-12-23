import {
  lazy,
  Suspense,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { PhotoIcon } from '../../icons'
import { Heading, Segments, Toggle } from '../../Settings'
import { ChevronIcon } from '../../pages/NavIcons'
import { SwapText } from '../../pages/SwapText'
import {
  PRESET_CHOICES,
  DEFAULT_BACKDROP,
  DIRECTIONAL,
  presetOf,
  sameBackdrop,
  setBackdrop,
  useBackdrop,
  type BackdropColour,
  type BackdropConfig,
  type BackdropSource,
  type BackdropPattern,
  type BackdropStyle,
  type BackdropEffect as EffectKind,
  type GradientLook,
  GRADIENT_CHOICES,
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
import { BackdropEffect } from './BackdropEffect'
import { GRADIENT_PICTURES, GradientBackdrop } from './GradientBackdrop'
import { PictureBackdrop, usePictureUrl } from './PictureBackdrop'
import { setHomeLook, useHomeLook } from '../home/config'
import { useBehindChats, useHomeGround } from '../home/ground'
import { HomeSetting } from '../home/HomeSetting'
import { inWords, Range } from './Range'
import { useEditing } from '../themes/editor'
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

/**
 * Settings › Appearance, under the themes: the New chat page (features/home/HomeSetting.tsx) and
 * what stands behind it. The gradient has its framings; the animated one comes with Sable's choices
 * (Settings › Appearance › Background there): a live miniature whose focus point can be dragged,
 * the presets, and every part of the look. Changes show at once and are kept at once. The fields
 * here exist only while this page is open, and stop with it like any other.
 */
export function Appearance() {
  const cfg = useBackdrop()
  const look = useHomeLook()
  const { behind } = useHomeGround(look)
  const { theme, wallpaper, own, used } = useThemeWallpaper()
  // Its editor has the same sliders, beside this page.
  const editing = useEditing()
  const stoppedFor = useStoppedWallpaper()
  // What the theme brings, wallpaper or bands, is the first choice and the one that stands until the
  // person takes another. TasteCode's: an amount of 0 draws nothing (shownSource), so the switch
  // says off then. Taking the amount down to 0 turns it off and keeps the strength it had, which
  // turning it on brings back; a 0 kept from before comes back at the default strength.
  const source = behind === 'bands' ? 'theme' : behind
  // Without a wallpaper the chats' bands have the page to themselves: off would change nothing.
  const leads = wallpaper !== undefined && wallpaper.kind !== 'colour' && wallpaper.leads !== false
  const effect = source === 'gradient' && cfg.effect === 'drift' ? 'none' : cfg.effect
  const { picture } = useKeptPicture()
  const shown = source !== 'off' && (source !== 'picture' || picture !== undefined)
  /** What moves by itself; a picture only drifts when it is told to. */
  const moves =
    source === 'gradient' ||
    source === 'pattern' ||
    (behind === 'theme' && wallpaper?.kind === 'program') ||
    (source === 'picture' && shown && effect === 'drift')
  const moved = useMovedSliders()
  const quietly = useBehindChats()
  const choose = (next: BackdropSource | 'theme') => {
    setOwnBackground(next !== 'theme')
    if (next === 'theme') setBackdrop({ source: 'bands' })
    else if (next === 'pattern' && cfg.amount <= 0)
      setBackdrop({ source: next, amount: DEFAULT_BACKDROP.amount })
    else setBackdrop({ source: next })
  }
  return (
    <>
      <Heading title="New chat page">
        <button
          className="yl-set__btn"
          disabled={look === 'bands' && !own && !moved && sameBackdrop(cfg, DEFAULT_BACKDROP)}
          onClick={() => {
            setHomeLook('bands')
            setOwnBackground(false)
            resetSliders(theme.id)
            setBackdrop(DEFAULT_BACKDROP)
          }}
        >
          Reset
        </button>
      </Heading>
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          <HomeSetting />
          <Row label="Background">
            <Segments<BackdropSource | 'theme'>
              label="Background"
              value={source}
              onChange={choose}
              options={[
                { id: 'theme', label: 'Theme' },
                { id: 'gradient', label: 'Gradient' },
                { id: 'pattern', label: 'Pattern' },
                { id: 'picture', label: 'Picture' },
                ...(look === 'quiet' || leads || source === 'off'
                  ? [{ id: 'off' as const, label: 'Off' }]
                  : []),
              ]}
            />
          </Row>
          {source === 'theme' && used && behind === 'theme' && (
            <>
              {stoppedFor && <p className="yl-bg__hint">{stoppedFor}</p>}
              {!editing && <ThemeSliders />}
            </>
          )}
          {source === 'gradient' && <LookTiles value={cfg.look} />}
          {source === 'picture' && <PicturePreview cfg={cfg} />}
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
          {source === 'pattern' && <Preview cfg={cfg} />}
          {source === 'pattern' && <Presets cfg={cfg} />}
          {/* The same two for every background, in the same place. */}
          {moves && (
            <Toggle
              label="Motion"
              detail={
                source === 'gradient'
                  ? 'Moves slowly, and shows when an agent starts or finishes.'
                  : 'It moves while you are here.'
              }
              on={!cfg.still}
              onChange={(moving) => setBackdrop({ still: !moving })}
            />
          )}
          {quietly && (
            <Toggle
              label="Behind chats"
              detail={
                source === 'theme' && quietly !== 'theme'
                  ? 'A quiet version of the app’s colours behind every chat.'
                  : 'A quiet version of it behind every chat.'
              }
              on={cfg.behindChats}
              onChange={(behindChats) => setBackdrop({ behindChats })}
            />
          )}
          {source === 'pattern' && <FineTuning cfg={cfg} />}
        </div>
      </div>
    </>
  )
}

/** Every part of the pattern by itself, folded away: a preset is all most people want. */
function FineTuning({ cfg }: { cfg: BackdropConfig }) {
  return (
    <details className="yl-bg__fine">
      <summary className="yl-bg__row">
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
      <Row label="Colour">
        <Segments<BackdropColour>
          label="Colour"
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

/** The gradient's framings as small pictures of themselves, one to choose. */
function LookTiles({ value }: { value: GradientLook }) {
  // By day the page draws them pale, which the kept pictures do not show.
  const day = useShownLook() === 'light'
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const at = Math.max(
    0,
    GRADIENT_CHOICES.findIndex((one) => one.id === value),
  )
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (at + step + GRADIENT_CHOICES.length) % GRADIENT_CHOICES.length
    setBackdrop({ look: GRADIENT_CHOICES[next]!.id })
    refs.current[next]?.focus()
  }
  return (
    <div className="yl-bg__looks" role="radiogroup" aria-label="Gradient" onKeyDown={key}>
      {GRADIENT_CHOICES.map((one, i) => (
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
          onClick={() => setBackdrop({ look: one.id })}
        >
          <span className="yl-bg__look-picture">
            {day ? (
              <GradientBackdrop look={one.id} />
            ) : (
              <img src={GRADIENT_PICTURES[one.id]} alt="" draggable={false} />
            )}
          </span>
          <span>{one.label}</span>
        </button>
      ))}
    </div>
  )
}

/** A setting with a control at its end (not a button itself, so it has no hover card). */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="yl-bg__row">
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
    <div className="yl-bg__row" role="group" aria-label={label}>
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
      className="yl-bg__preview"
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
      <div className="yl-bg__mini" aria-hidden>
        <i className="yl-bg__mini-list" />
        <i className="yl-bg__mini-box" />
      </div>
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
      {PRESET_CHOICES.map((p) => {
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
      <div className="yl-bg__row">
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
            data-soft=""
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            Change…
          </button>
          <button
            type="button"
            className="yl-set__btn"
            data-soft=""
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
    : 'Your theme’s wallpaper has a mistake in it, so its plain colour is shown.'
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

/** The page with the picture behind it as it is now, brightness, blur and effect included. */
function PicturePreview({ cfg }: { cfg: BackdropConfig }) {
  const url = usePictureUrl()
  if (!url) return null
  return (
    <div className="yl-bg__preview yl-bg__preview--live" aria-hidden>
      <PictureBackdrop url={url} />
      <BackdropEffect effect={cfg.effect} amount={cfg.effectAmount} src={url} fit="cover" />
      <div className="yl-bg__mini">
        <i className="yl-bg__mini-list" />
        <i className="yl-bg__mini-box" />
      </div>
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
    <div className="yl-bg__row">
      <span className="yl-set__label">{label}</span>
      <span className="yl-bg__slide">
        <Range {...at} label={label} first={first} onChange={onChange} />
        <span className="yl-bg__value">{inWords(at)}</span>
      </span>
    </div>
  )
}
