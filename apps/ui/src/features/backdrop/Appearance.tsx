import {
  lazy,
  Suspense,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { Heading, Segments, Toggle } from '../../Settings'
import { SwapText } from '../../pages/SwapText'
import {
  BACKDROP_PRESETS,
  DEFAULT_BACKDROP,
  DIRECTIONAL,
  onGradient,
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
import { GradientBackdrop, GRADIENT_PICTURES } from './GradientBackdrop'
import { PictureBackdrop, usePictureUrl } from './PictureBackdrop'
import { useHomeLook } from '../home/config'
import { HomeSetting } from '../home/HomeSetting'

/** The field's code (the engine and its worker) loads once the background is on, not with Settings. */
const Backdrop = lazy(() => import('./Backdrop').then((m) => ({ default: m.Backdrop })))

/**
 * Settings › Appearance: the New chat page (features/home/HomeSetting.tsx) and, for the quiet one,
 * the background behind it. Its own arcs (the default) and the gradient are a choice alone; the
 * animated one comes with Sable's choices
 * (Settings › Appearance › Background there): a live miniature whose focus point can be dragged,
 * the presets, and every part of the look. Changes show at once and are kept at once. The fields
 * here exist only while this page is open, and stop with it like any other.
 */
/** One short line under the chosen background and effect: what a person gets. */
const SOURCE_HINT: Record<BackdropSource, string> = {
  bands: 'The page’s own colours, turned down.',
  gradient: 'The colours of the app’s icon.',
  pattern: 'A slowly moving pattern.',
  picture: 'A picture of yours.',
  off: 'The plain dark page.',
}
const EFFECT_HINT: Record<EffectKind, string> = {
  none: '',
  grain: 'A fine film grain.',
  dither: 'Dots in the picture’s own colours.',
  drift: 'The light on the ring breathes slowly.',
}

export function Appearance() {
  const cfg = useBackdrop()
  const home = useHomeLook()
  // TasteCode's: an amount of 0 draws nothing (shownSource), so the switch says off then. Taking
  // the amount down to 0 turns it off and keeps the strength it had, which turning it on
  // brings back; a 0 kept from before comes back at the default strength.
  const source = shownSource(cfg)
  const on = source === 'pattern'
  const custom = cfg.colour === 'custom'
  const behind = onGradient(cfg.source) && (
    <Toggle
      label="Behind open chats"
      detail="The app’s colours, very quiet, behind what you read."
      on={cfg.behindChats}
      onChange={(behindChats) => setBackdrop({ behindChats })}
    />
  )
  // The chats' own page has no background to choose: what is set here would show nowhere on it.
  if (home === 'bands')
    return (
      <>
        <HomeSetting />
        {behind && (
          <div className="yl-set__sheet">
            <div className="yl-set__card yl-bg__card">{behind}</div>
          </div>
        )}
      </>
    )
  return (
    <>
      <HomeSetting />
      <Heading title="Background">
        <button
          className="yl-set__btn"
          disabled={sameBackdrop(cfg, DEFAULT_BACKDROP)}
          onClick={() => setBackdrop(DEFAULT_BACKDROP)}
        >
          Reset
        </button>
      </Heading>
      <div className="yl-set__sheet">
        <div className="yl-set__card yl-bg__card">
          {(cfg.source === 'gradient' || cfg.source === 'picture') && <LivePreview cfg={cfg} />}
          <div className="yl-bg__row yl-bg__row--choice">
            <Segments<BackdropSource>
              label="Background"
              value={source}
              onChange={(next) =>
                setBackdrop(
                  next === 'pattern'
                    ? {
                        source: next,
                        ...(cfg.amount > 0 ? {} : { amount: DEFAULT_BACKDROP.amount }),
                      }
                    : { source: next },
                )
              }
              options={[
                { id: 'bands', label: 'Bands' },
                { id: 'gradient', label: 'Gradient' },
                { id: 'pattern', label: 'Pattern' },
                { id: 'picture', label: 'Picture' },
                { id: 'off', label: 'Off' },
              ]}
            />
          </div>
          <p className="yl-bg__hint yl-bg__hint--choice">{SOURCE_HINT[source]}</p>
          {cfg.source === 'gradient' && <LookTiles value={cfg.look} />}
          {cfg.source === 'gradient' && (
            <Toggle
              label="Motion"
              detail="Moves slowly, and shows when an agent starts or finishes."
              on={!cfg.still}
              onChange={(moving) => setBackdrop({ still: !moving })}
            />
          )}
          {behind}
        </div>
      </div>
      {cfg.source === 'picture' && (
        <div className="yl-set__sheet">
          <div className="yl-set__card yl-bg__card">
            <PictureRows />
          </div>
        </div>
      )}
      {(cfg.source === 'gradient' || cfg.source === 'picture') && (
        <div className="yl-set__sheet">
          <div className="yl-set__card yl-bg__card">
            <Row label="Effect">
              <Segments<EffectKind>
                label="Effect"
                // The gradient moves by itself (Motion); Drift is for a picture.
                value={cfg.source === 'gradient' && cfg.effect === 'drift' ? 'none' : cfg.effect}
                onChange={(effect) => setBackdrop({ effect })}
                options={[
                  { id: 'none', label: 'None' },
                  { id: 'grain', label: 'Grain' },
                  { id: 'dither', label: 'Dither' },
                  ...(cfg.source === 'picture' ? [{ id: 'drift' as const, label: 'Drift' }] : []),
                ]}
              />
            </Row>
            {cfg.effect !== 'none' && !(cfg.source === 'gradient' && cfg.effect === 'drift') && (
              <p className="yl-bg__hint">
                {cfg.effect === 'drift' && cfg.source === 'picture'
                  ? 'Your picture turns very slowly.'
                  : EFFECT_HINT[cfg.effect]}
              </p>
            )}
            {cfg.effect !== 'none' && !(cfg.source === 'gradient' && cfg.effect === 'drift') && (
              <Slider
                label="Effect amount"
                value={cfg.effectAmount}
                onChange={(effectAmount) => setBackdrop({ effectAmount })}
              />
            )}
          </div>
        </div>
      )}{' '}
      {on && (
        <>
          <div className="yl-set__sheet">
            <div className="yl-set__card yl-bg__card">
              <Preview cfg={cfg} />
              <Presets cfg={cfg} />
            </div>
          </div>

          <Heading title="Look" />
          <div className="yl-set__sheet">
            <div className="yl-set__card">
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
                    { id: 'ascii', label: 'ASCII' },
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
              {custom && (
                <Stepper
                  label="Hue"
                  value={cfg.hue}
                  max={360}
                  step={15}
                  unit="°"
                  onChange={(hue) => setBackdrop({ hue })}
                />
              )}
              {custom && (
                <Stepper
                  label="Saturation"
                  value={cfg.saturation}
                  onChange={(saturation) => setBackdrop({ saturation })}
                />
              )}
            </div>
          </div>

          <Heading title="Motion and strength" />
          <div className="yl-set__sheet">
            <div className="yl-set__card">
              <Stepper
                label="Amount"
                value={cfg.amount}
                onChange={(amount) => setBackdrop(amount > 0 ? { amount } : { source: 'off' })}
              />
              <Stepper
                label="Reach"
                value={cfg.reach}
                onChange={(reach) => setBackdrop({ reach })}
              />
              <Stepper
                label="Detail"
                value={cfg.detail}
                onChange={(detail) => setBackdrop({ detail })}
              />
              <Stepper
                label="Speed"
                value={cfg.speed}
                onChange={(speed) => setBackdrop({ speed })}
              />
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
            </div>
          </div>
        </>
      )}
    </>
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
          <img src={GRADIENT_PICTURES[one.id]} alt="" draggable={false} />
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

  return (
    <>
      <div className="yl-bg__row">
        <span className="yl-set__words">
          <span className="yl-set__label">{picture ? 'Your picture' : 'No picture yet'}</span>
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
            {picture ? 'Change…' : 'Choose…'}
          </button>
          {picture && (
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
          )}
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
    </>
  )
}

// ── the live result and the sliders ──

/** The page's backdrop as it is now (the gradient or the picture, with its effect), small. */
function LivePreview({ cfg }: { cfg: BackdropConfig }) {
  const pictureUrl = usePictureUrl()
  const gradient = cfg.source === 'gradient'
  return (
    <div className="yl-bg__preview yl-bg__preview--live" aria-hidden>
      {gradient ? <GradientBackdrop look={cfg.look} /> : <PictureBackdrop url={pictureUrl} />}
      <BackdropEffect
        effect={cfg.effect}
        amount={cfg.effectAmount}
        src={gradient ? GRADIENT_PICTURES[cfg.look] : pictureUrl}
        fit={gradient ? 'stretch' : 'cover'}
      />
      <div className="yl-bg__mini">
        <i className="yl-bg__mini-list" />
        <i className="yl-bg__mini-box" />
      </div>
    </div>
  )
}

/** A continuous value 0-100: a slider with its number beside it. */
function Slider({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div className="yl-bg__row">
      <span className="yl-set__label">{label}</span>
      <span className="yl-bg__slide">
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={value}
          aria-label={label}
          style={{ '--yl-slide': value / 100 } as CSSProperties}
          onChange={(e) => onChange(Number(e.currentTarget.value))}
        />
        <span className="yl-bg__value">{value} %</span>
      </span>
    </div>
  )
}
