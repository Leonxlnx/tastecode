/**
 * Draws a theme's wallpaper program (docs/THEMES.md) on a canvas, off the page's thread
 * (wallpaper.worker.ts). The program comes from anybody, so it is never trusted with the graphics
 * card's time: it is built while others work, tried on a few hundred points first, then on more,
 * and only what these measured allows decides how large and how often it is drawn. One frame is
 * under way at a time and is waited for without blocking. A program that does not build, loses the
 * context or takes too long is stopped for good and says why; the page then shows the theme's
 * still colour. A computer that is busy with something else is not the program's fault: when even a
 * few points take long, or the program seems too slow, it waits and tries again.
 */
import type { ProgramFault } from '@harness/themes'

export type Colour3 = readonly [number, number, number]

export type WallpaperScene = {
  /** The page, in CSS pixels, and the screen's pixels in one of them. */
  width: number
  height: number
  density: number
  dark: boolean
  colours: { base: Colour3; text: Colour3; accent: Colour3; card: Colour3 }
  sliders: Readonly<Record<string, number>>
  /** 0 to 1: how much of the page's colour lies behind its text. */
  shade?: number | undefined
  /** 0 to 1 from the bottom left; null while it is away. */
  pointer: readonly [number, number] | null
  /** How fast its time goes, 1 by itself. */
  pace?: number | undefined
}

export type WallpaperStart = {
  canvas: OffscreenCanvas
  shader: string
  scene: WallpaperScene
  picture?: ImageBitmap | undefined
  /** Move, or draw one frame and hold still. */
  run: boolean
  /** Only find out whether it can be drawn. */
  trial?: boolean | undefined
  /** Hand every frame over as a picture instead of showing it on the canvas (shots.ts). */
  hand?: boolean | undefined
  /** What its clock starts at, in seconds. */
  at?: number | undefined
}

export type WallpaperStop = 'build' | 'slow' | 'lost' | 'none'

export type WallpaperReply =
  /** The first whole frame is on the canvas. `still`: this computer draws it without motion. */
  | { type: 'ready'; still: boolean }
  | { type: 'stopped'; why: WallpaperStop; faults?: ProgramFault[] | undefined }
  /** It is still at work: the page ends a worker that says nothing. */
  | { type: 'alive' }
  /** A frame, where they are handed over, and the time it shows. */
  | { type: 'frame'; picture: ImageBitmap; at: number }

/** The most points a frame has, whatever the screen: about a laptop's own. */
const MOST_POINTS = 1_600_000
const FRAME_MS = 1000 / 30
/** What a frame may cost the card, so the app beside it stays smooth. */
const GOOD_MS = 9
/** Above this at the lowest size it holds still instead of moving. */
const STILL_MS = 22
/** Above this for a single frame it is stopped. */
const STOP_MS = 120
/** The same where the processor draws it: that is done once, and then it holds still. */
const ONCE_MS = 400
/** The longest a try may be expected to take, and to be waited for before it is given up. */
const TRY_MS = 500
const WAIT_MS = 6_000
/** The first try's points: so few that a long wait for them is the computer's, not the program's. */
const FEW_POINTS = 600
const BUSY_MS = 60
/** How long a program rests while the card is busy, and how often it does before it may start. */
const REST_MS = 2_000
const RESTS = 5
/** How often a program that seems too slow is measured again, each time after a rest. */
const AGAIN = 2
const BUILD_MS = 10_000
const LEAST_SCALE = 0.5

/** How large and how often a program is drawn, from what a point costs (ms). */
export function pace(
  perPoint: number,
  { width, height, density }: Pick<WallpaperScene, 'width' | 'height' | 'density'>,
  once = false,
): { scale: number; mode: 'move' | 'still' | 'stop' } {
  const points = Math.max(1, width * height)
  const most = Math.min(density, Math.sqrt(MOST_POINTS / points))
  const least = Math.min(LEAST_SCALE, most)
  const fits = Math.sqrt(GOOD_MS / Math.max(perPoint, 1e-9) / points)
  const scale = Math.min(most, Math.max(least, fits))
  const cost = perPoint * points * scale * scale
  if (cost > (once ? ONCE_MS : STOP_MS)) return { scale, mode: 'stop' }
  if (once || cost > STILL_MS) return { scale, mode: 'still' }
  return { scale, mode: 'move' }
}

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))

class Stop extends Error {
  constructor(
    readonly why: WallpaperStop,
    readonly faults?: ProgramFault[],
  ) {
    super(why)
  }
}

export class WallpaperEngine {
  #gl: WebGL2RenderingContext | undefined
  #at = new Map<string, WebGLUniformLocation | null>()
  #scene: WallpaperScene
  #run: boolean
  #ended = false
  #moves = true
  /** How often it has rested for a card that is busy. */
  #rests = 0
  #scale = 1
  #clock = 0
  /** Pictures of the motion: drawn at exactly this time instead of the clock's. */
  #stepped: number | null = null
  #pointer: [number, number] = [-1, -1]
  #wake: (() => void) | undefined
  /** Something to draw: a new size, colour or slider. */
  #due = true

  constructor(
    private readonly start: WallpaperStart,
    private readonly say: (reply: WallpaperReply) => void,
    /** The compiler's words as faults (@harness/themes); handed in to keep the worker small. */
    private readonly faultsOf: (log: string) => ProgramFault[],
  ) {
    this.#scene = start.scene
    this.#run = start.run
    this.#clock = start.at ?? 0
  }

  set(scene: Partial<WallpaperScene>) {
    this.#scene = { ...this.#scene, ...scene }
    // The pointer moves 25 times a second: the next frame finds it where it is then. It neither
    // wakes a program that holds still nor cuts short the rest of one that moves.
    if (Object.keys(scene).every((key) => key === 'pointer')) return
    this.#due = true
    this.#wake?.()
  }

  run(run: boolean) {
    this.#run = run
    this.#wake?.()
  }

  step(seconds: number | null) {
    this.#stepped = seconds
    this.#due = true
    this.#wake?.()
  }

  end() {
    this.#ended = true
    this.#wake?.()
    this.#gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }

  async live(): Promise<void> {
    try {
      const gl = await this.#build()
      this.#picture(gl)
      // Drawn by the processor, every frame takes it from the app: one frame, and still.
      const once = this.#software(gl)
      let { scale, mode } = pace(await this.#measure(gl), this.#scene, once)
      // What was stopped stays stopped until the app starts anew: one busy moment does not decide it.
      for (let i = 0; mode === 'stop' && i < AGAIN && !this.#ended; i += 1) {
        await sleep(REST_MS)
        ;({ scale, mode } = pace(await this.#measure(gl), this.#scene, once))
      }
      if (mode === 'stop') throw new Stop('slow')
      this.#moves = mode === 'move'
      this.#scale = scale
      if (this.start.trial) {
        this.say({ type: 'ready', still: !this.#moves })
        return
      }
      await this.#loop(gl)
    } catch (error) {
      if (this.#ended) return
      this.#ended = true
      const stop = error instanceof Stop ? error : new Stop('lost')
      this.say({ type: 'stopped', why: stop.why, faults: stop.faults })
    }
  }

  #software(gl: WebGL2RenderingContext): boolean {
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
    return /swiftshader|llvmpipe|software|basic render/i.test(name)
  }

  async #build(): Promise<WebGL2RenderingContext> {
    const { canvas, shader } = this.start
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    })
    if (!gl) throw new Stop('none')
    this.#gl = gl
    canvas.addEventListener('webglcontextlost', () => this.#wake?.())
    // With this the card's driver builds beside us; without it a query below may wait a moment.
    const beside = gl.getExtension('KHR_parallel_shader_compile')
    const part = (type: number, source: string) => {
      const made = gl.createShader(type)
      if (!made) throw new Stop('lost')
      gl.shaderSource(made, source)
      gl.compileShader(made)
      return made
    }
    const vertex = part(gl.VERTEX_SHADER, VERTEX)
    const fragment = part(gl.FRAGMENT_SHADER, shader)
    const program = gl.createProgram()
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    if (beside) {
      const from = performance.now()
      while (!gl.getProgramParameter(program, beside.COMPLETION_STATUS_KHR)) {
        if (this.#ended || gl.isContextLost()) throw new Stop('lost')
        // Never asked for its result then: that would wait for it.
        if (performance.now() - from > BUILD_MS) throw new Stop('slow')
        await sleep(12)
        this.say({ type: 'alive' })
      }
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw new Stop('lost')
      const log = gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || ''
      throw new Stop('build', this.faultsOf(log))
    }
    gl.useProgram(program)
    const active = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS))
    for (let i = 0; i < active; i += 1) {
      const name = gl.getActiveUniform(program, i)?.name
      if (name) this.#at.set(name, gl.getUniformLocation(program, name))
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const corner = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    return gl
  }

  #picture(gl: WebGL2RenderingContext) {
    const { picture } = this.start
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    if (picture) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture)
    else {
      const base = this.#scene.colours.base.map((v) => Math.round(v * 255))
      const point = new Uint8Array([...base, 255])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, point)
    }
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, name, value)
    gl.uniform2f(this.#u('yl_picture_size'), picture?.width ?? 1, picture?.height ?? 1)
    picture?.close()
  }

  #u = (name: string) => this.#at.get(name) ?? null

  #draw(gl: WebGL2RenderingContext, width: number, height: number) {
    const scene = this.#scene
    const { base, text, accent, card } = scene.colours
    gl.viewport(0, 0, width, height)
    gl.uniform2f(this.#u('yl_pixels'), width, height)
    gl.uniform2f(this.#u('size'), scene.width, scene.height)
    gl.uniform1f(this.#u('time'), this.#stepped ?? this.#clock)
    gl.uniform2f(this.#u('pointer'), this.#pointer[0], this.#pointer[1])
    gl.uniform1i(this.#u('dark'), scene.dark ? 1 : 0)
    gl.uniform3f(this.#u('base'), ...base)
    gl.uniform3f(this.#u('text'), ...text)
    gl.uniform3f(this.#u('accent'), ...accent)
    gl.uniform3f(this.#u('card'), ...card)
    gl.uniform1f(this.#u('yl_shade'), scene.shade ?? 0)
    for (const [name, value] of Object.entries(scene.sliders)) gl.uniform1f(this.#u(name), value)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** How long the card took over what it was given last, waited for without holding anything up. */
  async #took(gl: WebGL2RenderingContext, most: number): Promise<number> {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    if (!sync) throw new Stop('lost')
    const from = performance.now()
    let said = 0
    for (;;) {
      await sleep(0)
      const state = gl.clientWaitSync(sync, 0, 0)
      const ms = performance.now() - from
      if (ms - said > 1_000) {
        said = ms
        this.say({ type: 'alive' })
      }
      if (state === gl.CONDITION_SATISFIED || state === gl.ALREADY_SIGNALED) {
        gl.deleteSync(sync)
        return ms
      }
      if (state === gl.WAIT_FAILED || gl.isContextLost()) throw new Stop('lost')
      if (ms > most) return Infinity
    }
  }

  /**
   * About so many points drawn where nobody sees them, and how long they took: the better of two,
   * as a busy computer makes one look slow and a slow program both.
   */
  async #try(gl: WebGL2RenderingContext, points: number): Promise<{ points: number; ms: number }> {
    const { width, height } = this.#scene
    const shape = Math.min(4, Math.max(0.25, width / Math.max(1, height)))
    const h = Math.max(1, Math.round(Math.sqrt(points / shape)))
    const w = Math.max(1, Math.round(h * shape))
    const target = gl.createFramebuffer()
    const surface = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, surface)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, surface)
    let ms = Infinity
    for (let i = 0; i < 2; i += 1) {
      this.#draw(gl, w, h)
      const took = await this.#took(gl, WAIT_MS)
      if (took === Infinity) throw new Stop('slow')
      ms = Math.min(ms, took)
      this.say({ type: 'alive' })
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.deleteFramebuffer(target)
    gl.deleteRenderbuffer(surface)
    return { points: w * h, ms }
  }

  /** What a point costs, tried on few points before many: the first try is never a long one. */
  async #measure(gl: WebGL2RenderingContext): Promise<number> {
    let last = await this.#try(gl, FEW_POINTS)
    for (; last.ms > BUSY_MS && this.#rests < RESTS && !this.#ended; this.#rests += 1) {
      await sleep(REST_MS)
      last = await this.#try(gl, FEW_POINTS)
    }
    let perPoint = last.ms > TRY_MS ? last.ms / last.points : 0
    for (const points of [12_000, 120_000]) {
      // What the try before says this one takes; past the line it is not begun.
      if (perPoint * points > TRY_MS) break
      const next = await this.#try(gl, points)
      // The wait itself is in both; the difference is the program's.
      perPoint = Math.max(0, next.ms - last.ms) / (next.points - last.points)
      last = next
    }
    return perPoint
  }

  async #loop(gl: WebGL2RenderingContext): Promise<void> {
    const { canvas } = this.start
    let drawn = false
    let before = 0
    let cost = 0
    let slow = 0
    let said = 0
    while (!this.#ended) {
      if (gl.isContextLost()) throw new Stop('lost')
      const moving = this.#run && this.#moves && this.#stepped === null
      if (!moving && !this.#due) {
        before = 0
        await new Promise<void>((resolve) => (this.#wake = resolve))
        this.#wake = undefined
        continue
      }
      this.#due = false
      const now = performance.now()
      if (moving && before)
        this.#clock += (Math.min(100, now - before) / 1000) * (this.#scene.pace ?? 1)
      before = now
      this.#aim(moving)
      const { width, height, density } = this.#scene
      const scale = Math.min(this.#scale, density)
      const w = Math.max(1, Math.round(width * scale))
      const h = Math.max(1, Math.round(height * scale))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      this.#draw(gl, w, h)
      // Taken before anything else is drawn; waiting for the card below is waiting for this too.
      const picture = this.start.hand ? canvas.transferToImageBitmap() : undefined
      const took = await this.#took(gl, WAIT_MS)
      if (this.#ended) return picture?.close()
      if (took === Infinity) throw new Stop('slow')
      if (picture) this.say({ type: 'frame', picture, at: this.#stepped ?? this.#clock })
      if (!drawn) {
        drawn = true
        this.say({ type: 'ready', still: !this.#moves })
      }
      if (!moving) continue
      if (now - said > 1_000) {
        said = now
        this.say({ type: 'alive' })
      }
      // Late once is the computer's; late for long means smaller, then not at all.
      cost = cost ? cost * 0.9 + took * 0.1 : took
      slow = took > STOP_MS * 2 ? slow + 1 : Math.max(0, slow - 1)
      if (cost > FRAME_MS && this.#scale > LEAST_SCALE) {
        this.#scale = Math.max(LEAST_SCALE, this.#scale * 0.75)
        cost = 0
      } else if (slow >= 6) {
        if ((await this.#try(gl, FEW_POINTS)).ms <= BUSY_MS) throw new Stop('slow')
        await sleep(REST_MS)
        slow = 0
        cost = 0
      }
      const rest = Math.max(4, Math.max(FRAME_MS, took * 2) - (performance.now() - now))
      await Promise.race([sleep(rest), new Promise<void>((resolve) => (this.#wake = resolve))])
      this.#wake = undefined
    }
  }

  /** The pointer is followed, never jumped to. */
  #aim(moving: boolean) {
    const to = this.#scene.pointer
    const [x, y] = this.#pointer
    if (!to) this.#pointer = [-1, -1]
    else if (x < 0 || !moving) this.#pointer = [...to]
    else this.#pointer = [x + (to[0] - x) * 0.18, y + (to[1] - y) * 0.18]
  }
}
