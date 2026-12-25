import { onLook } from '../../theme'

/**
 * What every living background shares: one WebGL2 canvas, its size, its clock and its frames. What is
 * on it is a painter's (ground-gl.ts, scenes/).
 *
 * Cheap by construction: 30 frames a second while it only lives (every frame while a wave runs), the
 * render scale drops while frames run late, and nothing is drawn while it is still. Its own time only
 * runs while it is alive, starts at 0 (the still picture) and comes up to speed and to rest softly,
 * so neither waking nor resting shows as a jump.
 */

/** What a painter is told for one frame. */
export interface LiveFrame {
  /** The drawing buffer. */
  width: number
  height: number
  /** The page under it, CSS px. */
  box: { width: number; height: number }
  /** Drawn pixels per CSS px. */
  px: number
  /** The background's own time; at 0 it is the still picture. */
  seconds: number
  /** Light arriving on a first paint: 0 to 1, and 1 at any other time. */
  bloom: number
  /** How far the wave of light of a message sent has run, 0 to 1; 1 while there is none. */
  wave: number
  /** 0 to 1: the calm light while an agent works. */
  glow: number
}

export interface Painter {
  draw(frame: LiveFrame): void
  /** Frames a second while it only lives; 30 unless told. */
  fps?: number
  /**
   * A picture made of cells: one drawn pixel covers this many CSS px (on a page of this size), in
   * whole device pixels.
   */
  cell?: number | ((box: LiveFrame['box']) => number)
  /** The most pixels it draws; on a bigger page they are scaled up (the picture is soft). */
  most?: number
}
/** Compiles and uploads what it needs; throws where that fails, and the still picture stays. */
export type BuildPainter = (gl: WebGL2RenderingContext) => Painter

/** What a living background can be asked to show. */
export type GroundCue = 'pulse' | 'work' | 'rest' | 'bloom'

const listeners = new Set<(cue: GroundCue) => void>()
/** Tell every living background: a message was sent, an agent works, it finished, a first paint. */
export function cueGround(cue: GroundCue) {
  for (const l of listeners) l(cue)
}

/**
 * Stepped time, for pictures of the motion: every background draws at exactly `seconds` of its own
 * time (breathing, a wave or bloom cued while stepped) instead of the clock. `null` gives the clock
 * back. Reached by the picture harness as `globalThis.__ground`.
 */
let stepped: number | null = null
const redraws = new Set<() => void>()
export function stepGround(seconds: number | null) {
  stepped = seconds
  for (const r of redraws) r()
}
const clockNow = () => (stepped === null ? performance.now() : stepped * 1000)
;(globalThis as { __ground?: unknown }).__ground = { step: stepGround, cue: cueGround }

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** From standing to full speed, and back. */
const PACE_MS = 1600
const WAVE_MS = 1800
const BLOOM_MS = 1800

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Compiles, links and uses a program over one full-page triangle. */
export function pageProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? '')
    return s
  }
  const program = gl.createProgram()!
  gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex))
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? '')
  gl.useProgram(program)
  return program
}

function drawnBySoftware(gl: WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
  return /swiftshader|llvmpipe|software|basic render/i.test(renderer)
}

/** Someone is at the window; without that nothing on it moves. */
const attended = () => document.visibilityState === 'visible' && document.hasFocus()

export class LiveCanvas {
  private painter: Painter
  private frame = 0
  private last = 0
  /** Animation time, advanced only while alive (so a still frame does not jump on waking). */
  private clock = 0
  /** 0 standing, 1 at full speed. */
  private pace = 0
  private scale = 1
  private late = 0
  private onTime = 0
  private waveAt = -1
  private glowFrom = 0
  private glowTo = 0
  private glowAt = -Infinity
  private bloomAt = -1
  private drawn = false
  private stop: () => void
  /** Work that began or ended while nobody was at the window: shown once someone is. */
  private missed: GroundCue | null = null
  /** Called after the first frame is on screen. */
  onFirst?: () => void

  /**
   * Null where there is no WebGL2 or the painter cannot be built: the still picture stays. With
   * `chip`, also where the processor would have to draw it.
   */
  static create(
    canvas: HTMLCanvasElement,
    build: BuildPainter,
    { alive, chip = false }: { alive: boolean; chip?: boolean },
  ): LiveCanvas | null {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'low-power',
    })
    if (!gl) return null
    const software = drawnBySoftware(gl)
    if (chip && software && stepped === null) return null
    try {
      return new LiveCanvas(canvas, gl, build, alive, software)
    } catch {
      return null
    }
  }

  /** What it covers; the canvas itself can be a cell larger. */
  private get page() {
    return this.canvas.parentElement ?? this.canvas
  }

  private constructor(
    private canvas: HTMLCanvasElement,
    private gl: WebGL2RenderingContext,
    build: BuildPainter,
    private alive: boolean,
    /** Drawn by the processor: every frame is costly, so it never moves by itself. */
    readonly software: boolean,
  ) {
    this.painter = build(gl)

    const redraw = () => this.request()
    const size = new ResizeObserver(redraw)
    size.observe(this.page)
    const listener = (cue: GroundCue) => this.cue(cue)
    listeners.add(listener)
    redraws.add(redraw)
    const unlook = onLook(redraw)
    // Moved to a screen of another scale: draw again at its pixels (a still picture would not).
    let scaleQuery: MediaQueryList | undefined
    const rescale = () => {
      scaleQuery?.removeEventListener('change', rescale)
      scaleQuery = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`)
      scaleQuery.addEventListener('change', rescale)
      redraw()
    }
    rescale()
    this.stop = () => {
      size.disconnect()
      scaleQuery?.removeEventListener('change', rescale)
      unlook()
      redraws.delete(redraw)
      listeners.delete(listener)
    }
  }

  /** Breathing, wandering, drifting; or standing (reduced motion, idle, hidden). */
  live(alive: boolean) {
    this.alive = alive
    const { missed } = this
    if (missed && attended()) {
      this.missed = null
      this.cue(missed)
    }
    this.request()
  }

  cue(cue: GroundCue) {
    if (stepped === null && !attended()) {
      if (cue === 'work' || cue === 'rest') this.missed = cue
      return
    }
    const now = clockNow()
    // Reduced motion: no wave, no bloom; the work glow is simply on or off.
    // Software drawing (no GPU) too: there every frame is costly.
    const calm = stepped === null && (this.software || reduced())
    const glowNow = this.glowValue(now)
    if (cue === 'pulse' && !calm) this.waveAt = now
    if (cue === 'bloom' && !calm) this.bloomAt = now
    if (cue === 'work' || cue === 'rest') {
      this.glowTo = cue === 'work' ? 1 : 0
      this.glowFrom = calm ? this.glowTo : glowNow
      // Work begins as the wave passes: its glow arrives after the crest, so the two read apart.
      const afterWave = cue === 'work' && this.waveAt >= 0 && now - this.waveAt < 900
      this.glowAt = calm ? now - 10_000 : afterWave ? this.waveAt + 900 : now
    }
    this.request()
  }

  dispose() {
    cancelAnimationFrame(this.frame)
    this.stop()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private glowValue(now: number) {
    // Work arrives over 1.2 s; finishing is one slow dimming back to rest (2.4 s).
    const span = this.glowTo > this.glowFrom ? 1200 : 2400
    if (now < this.glowAt) return this.glowFrom
    return (
      this.glowFrom + (this.glowTo - this.glowFrom) * ease(Math.min(1, (now - this.glowAt) / span))
    )
  }

  /** Whether something time-bound runs (a wave, the bloom, a glow coming or going). */
  private busy(now: number) {
    return (
      (this.waveAt >= 0 && now - this.waveAt < WAVE_MS) ||
      (this.bloomAt >= 0 && now - this.bloomAt < BLOOM_MS + 200) ||
      now - this.glowAt < 2400
    )
  }

  private request() {
    if (!this.frame) this.frame = requestAnimationFrame((t) => this.tick(t))
  }

  private tick(now: number) {
    this.frame = 0
    if (stepped !== null) {
      this.clock = stepped
      this.draw(clockNow())
      return
    }
    const alive = this.alive && !this.software
    // Coming to rest is motion too: none of it where motion is reduced or nobody is at the window.
    if (!alive && this.pace > 0 && (reduced() || !attended())) this.pace = 0
    const moving = alive || this.pace > 0
    const busy = this.busy(now)
    // Few frames a second while only breathing; every frame while a wave or bloom runs. Standing, one
    // comes only when something changed (its size, the look), and is always drawn.
    const every = moving && !busy ? 1000 / (this.painter.fps ?? 30) : 0
    if (this.drawn && every && now - this.last < every - 2) {
      if (moving) this.request()
      return
    }
    const step = this.last ? Math.min(100, now - this.last) : 0
    // A frame that comes much later than asked for lowers the render scale (the picture is soft).
    // A long run of frames on time raises it again.
    if (this.drawn && (moving || busy) && step > (every || 16.7) * 1.6) {
      this.onTime = 0
      if (++this.late > 8 && this.scale > 0.5) {
        this.scale = Math.max(0.5, this.scale - 0.25)
        this.late = 0
      }
    } else {
      this.late = Math.max(0, this.late - 1)
      if (++this.onTime > 240 && this.scale < 1) {
        this.scale = Math.min(1, this.scale + 0.25)
        this.onTime = 0
      }
    }
    this.last = now
    if (moving) {
      this.pace = Math.min(1, Math.max(0, this.pace + ((alive ? 1 : -1) * step) / PACE_MS))
      this.clock += (step / 1000) * ease(this.pace)
    }
    this.draw(now)
    if (alive || this.pace > 0 || busy) this.request()
  }

  private draw(now: number) {
    const { gl, canvas, page } = this
    const box = { width: page.clientWidth, height: page.clientHeight }
    if (!box.width || !box.height) return
    const dpr = devicePixelRatio || 1
    const { cell, most = Infinity } = this.painter
    let px: number
    let width: number
    let height: number
    if (cell) {
      const side = Math.max(1, Math.round((typeof cell === 'function' ? cell(box) : cell) * dpr))
      px = dpr / side
      // One more than fits: the page seldom ends where a cell does, and the first one begins on a
      // whole device pixel.
      width = Math.ceil(box.width * px) + 1
      height = Math.ceil(box.height * px) + 1
      const at = page.getBoundingClientRect()
      const snap = (v: number) => (Math.floor(v * dpr + 0.01) - v * dpr) / dpr
      canvas.style.cssText = `inset: auto; left: ${snap(at.left)}px; top: ${snap(at.top)}px; width: ${width / px}px; height: ${height / px}px; image-rendering: pixelated`
    } else {
      px = dpr * this.scale * Math.min(1, Math.sqrt(most / (box.width * box.height * dpr * dpr)))
      width = Math.max(1, Math.round(box.width * px))
      height = Math.max(1, Math.round(box.height * px))
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    this.painter.draw({
      width,
      height,
      box,
      px,
      seconds: this.clock,
      // Never before their start (stepped pictures go back in time; the clock never does).
      bloom: this.bloomAt < 0 || now < this.bloomAt ? 1 : ease((now - this.bloomAt) / BLOOM_MS),
      wave: this.waveAt >= 0 && now >= this.waveAt ? Math.min(1, (now - this.waveAt) / WAVE_MS) : 1,
      // While working (and only then), the glow breathes a little (4 s): alive, never a blink.
      glow:
        this.glowValue(now) *
        (this.glowTo === 1 ? 0.85 + 0.15 * Math.sin((Math.PI * 2 * now) / 4000) : 1),
    })
    if (!this.drawn) {
      this.drawn = true
      this.onFirst?.()
    }
  }
}
