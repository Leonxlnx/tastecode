import { onLook, shownLook } from '../../theme'
import { BLUE_NOISE } from './bluenoise'
import { TABLE, type Framing } from './ground'

/**
 * The gradient wallpaper drawn live: one full-page triangle and one fragment shader that reads the
 * icon's measured colour-by-distance-and-angle table (ground.ts, made from the icon by
 * scripts/backdrop-logo.mjs) and a 64 px blue-noise tile. Colour is worked in OKLab in floating
 * point and only the last step rounds to 8 bit, through the noise, so no band shows.
 *
 * Alive, it breathes (the bands swell and ease back), the light wanders along the arc and the
 * centre drifts; it answers the app: `pulse` (a soft wave of light out through the bands),
 * `glow` (a calm steady light while an agent works; off again settles it), `bloom` (light arrives
 * on a first paint). Cheap by construction: no loop in the shader, two texture reads a pixel,
 * 30 frames a second while only breathing (60 while a wave runs), the render scale drops if frames
 * run late, and nothing is drawn while it is still.
 */

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D lut;
uniform sampler2D noise;
uniform vec2 size;      // drawing buffer, device px
uniform vec2 centre;    // ring centre, device px from the top left
uniform float k;        // icon px per device px
uniform float turn;     // radians
uniform vec4 table;     // dr, rows, t0 (radians), dt * columns (radians)
uniform float light;    // 0 dark .. 1 full (bloom)
uniform vec3 wave;      // radius (icon px), width, strength
uniform float glow;     // 0..1
uniform float pale;     // 1 in the light theme: the same picture, light
out vec4 colour;

vec3 toLinear(vec3 lab) {
  float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 d = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) - centre;
  float r = length(d) * k;
  float a = atan(d.y, d.x) - turn;
  a = mod(a + 3.14159265, 6.28318531) - 3.14159265;
  vec2 uv = vec2((a - table.z) / table.w, r / (table.x * table.y));
  vec3 lab = texture(lut, uv).xyz - vec3(0.0, 0.5, 0.5);
  // A wave of light out through the bands, and the steady light of work on the band itself.
  float band = exp(-pow((r - 212.0) / 46.0, 2.0));
  float w = wave.z * exp(-pow((r - wave.x) / wave.y, 2.0));
  lab.x += 0.1 * w + 0.06 * glow * band;
  lab.yz *= 1.0 + 0.12 * w + 0.12 * glow * band;
  // Bloom: the navy is there from the start; only the arc's light grows out of it.
  float arc = 1.0 - smoothstep(250.0, 330.0, r);
  lab.x *= mix(1.0, light, arc);
  lab.yz *= mix(1.0, mix(0.6, 1.0, light), arc);
  // Light theme: the navy becomes a pale sky dark text reads on (never grey: it keeps a little of
  // its blue), while the arc keeps its colour, only lifted, so the icon stays in it.
  float chroma = length(lab.yz);
  float skyL = 0.93 + 0.05 * lab.x;
  float arcL = 0.62 + 0.4 * lab.x;
  float skyC = max(chroma * 0.4, 0.03);
  float arcC = chroma * 0.85;
  float lifted = mix(skyL, arcL, arc);
  float tinted = mix(skyC, arcC, arc);
  lab.x = mix(lab.x, lifted, pale);
  lab.yz *= mix(1.0, chroma > 0.0001 ? tinted / chroma : 1.0, pale);
  vec3 c = toSrgb(toLinear(lab)) * 255.0;
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec3 n = vec3(
    texelFetch(noise, q & 63, 0).r,
    texelFetch(noise, (q + ivec2(31, 17)) & 63, 0).r,
    texelFetch(noise, (q + ivec2(7, 41)) & 63, 0).r);
  colour = vec4(floor(c + n) / 255.0, 1.0);
}`

/** What the wallpaper can be asked to show. */
export type GroundCue = 'pulse' | 'work' | 'rest' | 'bloom'

const listeners = new Set<(cue: GroundCue) => void>()
/** Tell every live wallpaper: a message was sent, an agent works, it finished, a first paint. */
export function cueGround(cue: GroundCue) {
  for (const l of listeners) l(cue)
}

/**
 * Stepped time, for pictures of the motion: every wallpaper draws at exactly `seconds` of its own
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

let table: Float32Array | undefined
function lutData() {
  if (table) return table
  const bytes = Uint8Array.from(atob(TABLE.data), (c) => c.charCodeAt(0))
  const words = new Uint16Array(bytes.buffer)
  const cells = TABLE.rows * TABLE.columns
  table = new Float32Array(cells * 4)
  for (let i = 0; i < cells; i++) {
    table[i * 4] = words[i * 3]! / 65535
    table[i * 4 + 1] = words[i * 3 + 1]! / 65535
    table[i * 4 + 2] = words[i * 3 + 2]! / 65535
    table[i * 4 + 3] = 1
  }
  return table
}

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

export interface GroundOptions {
  framing: Framing
  /** Breathing, wandering, drifting. Off: one still frame (reduced motion, idle, hidden). */
  alive: boolean
}

export class Ground {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private u: Record<string, WebGLUniformLocation | null> = {}
  private frame = 0
  private last = 0
  private start = performance.now()
  /** Animation time, advanced only while alive (so a still frame does not jump on waking). */
  private clock = 0
  private scale = 1
  private late = 0
  private onTime = 0
  private opts: GroundOptions
  private waveAt = -1
  private glowFrom = 0
  private glowTo = 0
  private glowAt = -Infinity
  private bloomAt = -1
  private stop: () => void
  readonly software: boolean
  /** Called after the first frame is on screen. */
  onFirst?: () => void
  private drawn = false

  static create(canvas: HTMLCanvasElement, opts: GroundOptions): Ground | null {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'low-power',
    })
    if (!gl) return null
    try {
      return new Ground(canvas, gl, opts)
    } catch {
      return null
    }
  }

  private constructor(
    private canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    opts: GroundOptions,
  ) {
    this.gl = gl
    this.opts = opts
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
    this.software = /swiftshader|llvmpipe|software|basic render/i.test(renderer)
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, source)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(s) ?? '')
      return s
    }
    const program = gl.createProgram()!
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX))
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? '')
    this.program = program
    gl.useProgram(program)
    for (const name of [
      'lut',
      'noise',
      'size',
      'centre',
      'k',
      'turn',
      'table',
      'light',
      'wave',
      'glow',
      'pale',
    ])
      this.u[name] = gl.getUniformLocation(program, name)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const at = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(at)
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      TABLE.columns,
      TABLE.rows,
      0,
      gl.RGBA,
      gl.FLOAT,
      lutData(),
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    const noise = Uint8Array.from(atob(BLUE_NOISE), (c) => c.charCodeAt(0))
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, noise)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.uniform1i(this.u['lut']!, 0)
    gl.uniform1i(this.u['noise']!, 1)
    const rad = Math.PI / 180
    gl.uniform4f(
      this.u['table']!,
      TABLE.dr,
      TABLE.rows,
      TABLE.t0 * rad,
      TABLE.dt * TABLE.columns * rad,
    )

    const size = new ResizeObserver(() => this.request())
    size.observe(canvas)
    const listener = (cue: GroundCue) => this.cue(cue)
    listeners.add(listener)
    const redraw = () => this.request()
    redraws.add(redraw)
    const unlook = onLook(() => this.request())
    // Moved to a screen of another scale: draw again at its pixels (a still picture would not).
    let scaleQuery: MediaQueryList | undefined
    const rescale = () => {
      scaleQuery?.removeEventListener('change', rescale)
      scaleQuery = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`)
      scaleQuery.addEventListener('change', rescale)
      this.request()
    }
    rescale()
    this.stop = () => {
      size.disconnect()
      scaleQuery?.removeEventListener('change', rescale)
      unlook()
      redraws.delete(redraw)
      listeners.delete(listener)
    }
    this.request()
  }

  /** New framing or aliveness. */
  set(opts: GroundOptions) {
    this.opts = opts
    this.request()
  }

  cue(cue: GroundCue) {
    const now = clockNow()
    // Reduced motion: no wave, no bloom; the work glow is simply on or off.
    // Software drawing (no GPU) too: there every frame is costly.
    const calm =
      stepped === null && (this.software || matchMedia('(prefers-reduced-motion: reduce)').matches)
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
    const t = Math.min(1, (now - this.glowAt) / span)
    const value = this.glowFrom + (this.glowTo - this.glowFrom) * ease(t)
    return value
  }

  /** Whether something time-bound runs (a wave, the bloom, a glow coming or going). */
  private busy(now: number) {
    return (
      (this.waveAt >= 0 && now - this.waveAt < 1800) ||
      (this.bloomAt >= 0 && now - this.bloomAt < 2000) ||
      now - this.glowAt < 2400
    )
  }

  private request() {
    if (!this.frame) this.frame = requestAnimationFrame((t) => this.tick(t))
  }

  private tick(frameAt: number) {
    this.frame = 0
    if (stepped !== null) {
      this.clock = stepped
      this.draw(clockNow())
      return
    }
    const now = frameAt
    const alive = this.opts.alive && !this.software
    const busy = this.busy(now)
    // 30 frames a second while only breathing; every frame while a wave or bloom runs.
    const due = busy ? 0 : alive ? 30 : Infinity
    if (this.drawn && due && now - this.last < 1000 / due - 2) {
      if (alive) this.request()
      return
    }
    const step = this.last ? Math.min(100, now - this.last) : 0
    // A frame that comes much later than asked for lowers the render scale (the picture is soft).
    // A long run of frames on time raises it again.
    if (this.drawn && (alive || busy) && step > (busy ? 16.7 : 33.3) * 1.6) {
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
    if (alive) this.clock += step / 1000
    this.draw(now)
    if (alive || busy) this.request()
  }

  private draw(now: number) {
    const { gl, canvas } = this
    const dpr = devicePixelRatio || 1
    const cw = canvas.clientWidth
    const ch = canvas.clientHeight
    if (!cw || !ch) return
    const width = Math.max(1, Math.round(cw * dpr * this.scale))
    const height = Math.max(1, Math.round(ch * dpr * this.scale))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    const f = this.opts.framing
    const t = this.clock
    const tau = Math.PI * 2
    const px = width / cw // device px per CSS px
    // Breathing: the bands swell and ease back (17 s); the light wanders along the arc (41 s);
    // the centre drifts (53 s and 37 s). All small: it is the same picture, alive.
    const breathe = 1 + 0.018 * Math.sin((tau * t) / 17)
    const wander = (4 * Math.sin((tau * t) / 41) * Math.PI) / 180
    const cx = (cw / 2 + f.x * ch + 0.012 * ch * Math.sin((tau * t) / 53)) * px
    const cy = (f.y * ch + 0.01 * ch * Math.cos((tau * t) / 37)) * px
    let light = 1
    let swell = 1
    if (this.bloomAt >= 0) {
      const b = now < this.bloomAt ? 1 : ease((now - this.bloomAt) / 1800)
      light = 0.35 + 0.65 * b
      swell = 0.9 + 0.1 * b
    }
    gl.uniform2f(this.u['size']!, width, height)
    gl.uniform2f(this.u['centre']!, cx, cy)
    gl.uniform1f(this.u['k']!, f.scale / ch / px / breathe / swell)
    gl.uniform1f(this.u['turn']!, (f.turn * Math.PI) / 180 + wander)
    gl.uniform1f(this.u['light']!, light)
    gl.uniform1f(this.u['pale']!, shownLook() === 'light' ? 1 : 0)
    // The wave: a front of light from inside the disc out past the band in 1.8 s, quick to come, slow to go.
    // Never before its start (stepped pictures go back in time; the clock never does).
    const w = this.waveAt >= 0 && now >= this.waveAt ? (now - this.waveAt) / 1800 : 1
    gl.uniform3f(
      this.u['wave']!,
      120 + 300 * w,
      30,
      w < 1 ? Math.min(1, w / 0.15) * (1 - w) ** 1.5 : 0,
    )
    const g = this.glowValue(now)
    // While working (and only then), the glow breathes a little (4 s): alive, never a blink.
    const breathing = this.glowTo === 1 ? 0.85 + 0.15 * Math.sin((tau * now) / 4000) : 1
    gl.uniform1f(this.u['glow']!, g * breathing)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (!this.drawn) {
      this.drawn = true
      this.onFirst?.()
    }
  }
}
