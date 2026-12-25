import type { Look } from '../../../theme'
import { pageProgram, type BuildPainter } from '../live'
import { SCENES } from '../scenes'
import { between, fromLab, light, smooth, texture, toLab, wholePage, type Triple } from './paint'

/**
 * Syntax, alive: the light of the logo as folds of silk around one point, its edge coming apart into
 * cells. What moves is worked out on the processor for 256 angles (a small table, about 0.4 ms a
 * frame); a pixel only looks up where the folds lie. At 0 seconds it is the still picture, laid out
 * like `object-fit: cover` with the same position.
 */

const ASPECT = 1.6 // of the composition; its height is 1
const ARC = { x: -0.85, y: 1.55, r: 1.62 } // the point the folds lie around, measured from the middle of the picture
const COLS = 256
const ROWS = 12
const A0 = -0.4 // the angles the table covers
const A1 = 1.2
const FOLDS = 7
const EDGE = [1, 0.964, 0.908, 0.852, 0.785, 0.715, 0.63] // where the edge of each fold lies; 1 is the rim
const GAIN = [1.7, 2, 1.55, 1.4, 1.2, 1.2, 0.9] // the light it catches
const TW = 1024 // the threads
const TH = 128
const f = (n: number) => n.toFixed(4)
const list = (a: readonly number[]) => `float[${a.length}](${a.map(f).join(',')})`

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0., 1.); }`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D ramp, table, silk;
uniform vec2 size;
uniform float pale, lod;
uniform vec3 view; // pixels per height of the composition, and how far the middle of the canvas lies from its middle
uniform vec4 arc;  // centre, radius, drift of the threads
out vec4 o;
const float CELL = 1. / 160.;
const vec2 CORNER = vec2(${f(-ASPECT / 2)}, -.5);
const float E[7] = ${list(EDGE)};
const float PLACE[7] = float[7](.965, .875, .70, .53, .20, .36, .10); // on the colours of the logo, 0 its core, 1 its rim
const float DUSK[7] = float[7](-.02, .25, .31, .13, .06, .05, .0);    // how far that place moves inward where little light falls
const float SLANT[7] = float[7](.05, -.16, .13, -.10, .15, -.12, .10); // how far the threads run across the fold

float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float fall(float a, float b, float x) { return 1. - smoothstep(a, b, x); }
vec3 ink(float s) { return textureLod(ramp, vec2(clamp(s, 0., 1.6) / 1.6, .5), 0.).rgb; }
vec3 rich(vec3 c, float k) { return max(mix(vec3(dot(c, vec3(.25, .6, .15))), c, k), 0.); }
vec4 row(float a, int i) { return textureLod(table, vec2((a - (${f(A0)})) / ${f(A1 - A0)}, (float(i) + .5) / ${ROWS}.), 0.); }
vec2 polar(vec2 p) { vec2 d = p - arc.xy; return vec2(length(d) / arc.z, atan(d.x, -d.y)); }
float bayer(ivec2 p) {
  int x = p.x & 7, y = p.y & 7, q = x ^ y;
  return (float(((q & 1) << 5) | ((y & 1) << 4) | ((q & 2) << 2) | ((y & 2) << 1) | ((q & 4) >> 1) | ((y & 4) >> 2)) + .5) / 64.;
}

// Outside the rim: night (or morning), with three folds that only just show
vec3 sky(vec2 ra, vec4 rim) {
  float x = max(ra.x - 1. - rim.x, 0.), near = smoothstep(0., .05, x);
  vec3 c;
  if (pale > .5) {
    c = mix(vec3(.885, .892, .950), vec3(.79, .81, .95), exp(-x / .35) * .75);
    c = mix(c, vec3(.86, .70, .985), .40 * exp(-x / .05) * min(rim.y, 1.));
  } else {
    c = vec3(.0011, .0013, .0034) + vec3(.0040, .0110, .058) * exp(-x / .15) * (.30 + .70 * rim.y) + vec3(.0012, .0030, .0140) * exp(-x / .45);
    c += vec3(.022, .004, .018) * exp(-x / .07) * smoothstep(.60, .90, ra.y);
  }
  for (int i = 0; i < 3; i++) {
    vec4 k = row(ra.y, 8 + i);
    float y = 1.25 + .165 * float(i) + k.x - ra.x, z = max(y, 0.), front = smoothstep(-k.y, k.y, y);
    vec3 under = pale > .5 ? c * (1. - .05 * exp(-max(-y, 0.) / .03) * (1. - front)) : c;
    vec3 fold = pale > .5 ? mix(c * vec3(.955, .960, .990), vec3(.985, .985, 1.), (.75 * exp(-z / .05) + .25 * exp(-z / .16)) * k.z)
      : c * .55 + vec3(.0022, .0046, .0215) * k.z * (.75 * exp(-z / .035) + .45 * exp(-z / .14));
    c = mix(under, fold, front * near);
  }
  return c;
}

vec3 folds(vec2 ra, float px, vec3 c) {
  float clip = 1.;
  for (int i = 0; i < ${FOLDS}; i++) {
    float n = float(i);
    vec4 k = row(ra.y, i);
    float x = E[i] + k.x - ra.x, into = max(x, 0.), w = max(px * .8, k.y), front = smoothstep(-w, w, x) * clip;
    if (i == 0) clip = front;
    float thread = max(1. + 1.75 * (textureLod(silk, vec2(x * 1.45 + n * .37 + ra.y * SLANT[i], ra.y * .30 + n * .171 + arc.w), lod)[i & 3] - .5), 0.);
    float light = k.z * (.60 * inversesqrt(1. + into / k.w) + .55 * exp(-into / (.052 + .003 * n))) * thread, q = light / (1. + light);
    // little light: deep blue and violet. More: the logo's own colour. Most: its silver, at the rim its pink
    float low = fall(.12, .70, q);
    vec3 own = ink(PLACE[i] - into * (i == 1 ? 1. : .7) - (pale > .5 ? 0. : DUSK[i]) * low);
    vec3 lit;
    if (pale > .5) {
      lit = mix(mix(own, vec3(.38, .36, .97), .22) * 1.06, vec3(.985, .94, .985), .10 + .86 * smoothstep(.06, .72, q));
      lit = mix(vec3(.78, .78, .96), lit, .46 + .54 * min(row(ra.y, 7).y, 1.));
    } else {
      vec3 hue = rich(own, 1.10 + .16 * low), deep = mix(vec3(.070, .010, .205), vec3(.016, .026, .270), clamp(n / 2., 0., 1.));
      hue = mix(mix(deep, hue, .14), hue, smoothstep(.02, .48, q));
      hue = mix(hue, i == 0 ? vec3(1., .62, .88) : vec3(.93, .82, .97), smoothstep(.40, .80, q) * (i == 0 ? .70 : .85));
      lit = hue * (1.58 * light / (1. + .55 * light) + .030 * (1. - .1 * n)) + c * .10;
    }
    float s = i == 0 ? 1. : 1. - mix(.62, .20, pale) * exp(-max(-x, 0.) / .022) * (1. - front);
    vec3 shade = pale > .5 ? pow(vec3(s), vec3(1.5, 1.9, .35)) : vec3(s);
    c = mix(c * mix(vec3(1.), shade, clip), lit, front * (i == 0 ? 1. : .92));
  }
  return c;
}

vec3 srgb(vec3 c) { c = clamp(c, 0., 1.); return mix(12.92 * c, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }

void main() {
  vec2 at = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  float px = 1. / view.x;
  vec2 p = (at - .5 * size) * px + view.yz, ra = polar(p);
  vec4 rim = row(ra.y, 7);
  float x = ra.x - 1. - rim.x;
  vec3 c = vec3(0.), back = c;
  if (x > -.07) c = back = sky(ra, rim);
  if (x < .04) c = folds(ra, px / arc.z, c);
  if (x > -.07 && x < .26) { // the edge comes apart: the light itself is cut into cells, which thin out into the dark
    vec2 g = (p - CORNER) / CELL, q = floor(g), rc = polar((q + .5) * CELL + CORNER), e = abs(g - q - .5);
    vec4 k = row(rc.y, 7);
    float d = rc.x - 1. - k.x, lamp = min(k.y, 1.), cut = smoothstep(-.55 * k.z - .002, 0., d) * smoothstep(.009, .022, k.z);
    if (cut > 0.) {
      float chance = hash(q + 3.), soft = .5 * px / CELL;
      float cover = (1. - .16 * cut) * exp(-max(d, 0.) / k.z) * fall(k.w * .45, k.w, d);
      float need = mix(bayer(ivec2(q)), chance, .12 + .50 * fall(.08, .55, cover)) * .95 + .03;
      vec2 box = 1. - smoothstep(vec2(.40 - soft), vec2(.40 + soft), e);
      float on = smoothstep(need - .02, need + .02, cover) * mix(1., box.x * box.y, smoothstep(0., .55, cut)), faint = fall(.05, .75, cover);
      // a cell keeps the colour the light has as far inside the edge as the cell lies outside
      vec3 own = rich(folds(vec2(1. + k.x - row(rc.y, 0).y - .002 - abs(d) * .55, rc.y), px / arc.z, vec3(0.)), 1.24);
      vec3 cell = pale > .5
        ? mix(back, mix(mix(ink(.93), own, .25), vec3(.40, .36, .96), faint * .75), (.30 + .62 * cover) * (.55 + .45 * chance))
        : mix(own, vec3(.055, .060, .42) * (.25 + lamp), faint * .72) * (.34 + .80 * cover) * (.70 + .55 * chance * chance) + back;
      c = mix(c, mix(back, cell, on), smoothstep(0., .5, cut));
    }
  }
  if (pale < .5) { c = max(c * 1.25, 0.); c *= (1. + c * .12) / (1. + c * .62); }
  c = srgb(c);
  // a fine grain, so that no dark slope ever shows steps
  float grain = hash(gl_FragCoord.xy + 17.) + hash(gl_FragCoord.xy * 1.3 + 91.) - 1., lum = dot(c, vec3(.3, .6, .1));
  o = vec4(c + grain * (.008 + .05 * lum * (1. - lum)), 1.);
}`

// The colours of the logo from its core outward, blended in OKLab so that none turns grey on the way to the next.
const STOPS: readonly [number, string][] = [
  [0, '#5a49d8'],
  [0.16, '#6453e1'],
  [0.3, '#7a53da'],
  [0.4, '#6a4fd6'],
  [0.52, '#8657dc'],
  [0.62, '#a474dd'],
  [0.74, '#be9cd6'],
  [0.84, '#d99fd8'],
  [0.9, '#ed72c6'],
  [0.96, '#ee4ab8'],
  [1.02, '#c23ca1'],
  [1.08, '#7a317f'],
  [1.14, '#3a2560'],
  [1.22, '#1a2452'],
  [1.34, '#101a3a'],
  [1.6, '#07091a'],
]

function colours(n = 512) {
  const out = new Float32Array(n * 4)
  const stops = STOPS.map(([at, hex]): [number, Triple] => [at, toLab(light(hex))])
  for (let i = 0, k = 0; i < n; i++) {
    const s = ((i + 0.5) / n) * 1.6
    while (k < stops.length - 2 && stops[k + 1]![0] < s) k++
    const [from, to] = [stops[k]!, stops[k + 1]!]
    const c = fromLab(between(from[1], to[1], smooth(from[0], to[0], s)))
    out.set([...c.map((v) => Math.max(0, v)), 1], i * 4)
  }
  return out
}

function chance(n: number) {
  n *= 0.1031
  n -= Math.floor(n)
  n *= n + 33.33
  n *= n + n
  return n - Math.floor(n)
}

/** The threads: noise in four sizes, long along a fold, short across it. Tiles both ways. */
function threads() {
  const out = new Uint8Array(TW * TH * 4)
  const sum = new Float32Array(TW * TH)
  let seed = 7
  const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
  for (let channel = 0; channel < 4; channel++) {
    sum.fill(0)
    let weight = 0.5
    let total = 0
    for (const [across, along] of [
      [9, 5],
      [23, 8],
      [61, 11],
      [173, 14],
    ] as const) {
      const lattice = Float32Array.from({ length: across * along }, next)
      const lines = new Float32Array(TW * along)
      for (let x = 0; x < TW; x++) {
        const at = (x / TW) * across
        const i = Math.floor(at)
        const u = smooth(0, 1, at - i)
        for (let j = 0; j < along; j++)
          lines[j * TW + x] =
            lattice[j * across + i]! * (1 - u) + lattice[j * across + ((i + 1) % across)]! * u - 0.5
      }
      for (let y = 0; y < TH; y++) {
        const at = (y / TH) * along
        const j = Math.floor(at)
        const v = smooth(0, 1, at - j)
        const upper = j * TW
        const lower = ((j + 1) % along) * TW
        for (let x = 0; x < TW; x++)
          sum[y * TW + x]! += weight * (lines[upper + x]! * (1 - v) + lines[lower + x]! * v)
      }
      total += weight
      weight *= 0.58
    }
    for (let i = 0; i < sum.length; i++) out[i * 4 + channel] = (sum[i]! / total + 0.5) * 255 + 0.5
  }
  return out
}

const NOISE = Float32Array.from({ length: 128 }, (_, i) => chance(i))
function noise(x: number) {
  const i = x | 0
  const u = x - i
  const s = u * u * (3 - 2 * u)
  return NOISE[i]! * (1 - s) + NOISE[i + 1]! * s
}
/** The same noise closed to a ring of 64, for what drifts without end. */
function ring(x: number) {
  const i = Math.floor(x)
  const u = x - i
  const s = u * u * (3 - 2 * u)
  return NOISE[i & 63]! * (1 - s) + NOISE[(i + 1) & 63]! * s
}
const DIM = Array.from({ length: FOLDS }, (_, i) => 0.0035 + 0.004 * chance(i + 9))
const FAR = Array.from({ length: 3 }, (_, i) => 0.0025 + 0.01 * chance(i + 2))
const FROM = 4 // keeps every lattice place positive

/** Where the folds lie and how much light they catch, for every angle, at `t` seconds.
 *  Nothing wanders off: each fold swings around the place it was composed in, at its own slow pace.
 *  `energy`: how much stronger the lamp stands, 1 for as it is. */
function layOut(out: Float32Array, t: number, energy: number) {
  const swing = (pace: number) => Math.sin(t * pace)
  const lampAt = 0.585 + 0.05 * swing(0.13)
  const breath = (1 + 0.05 * swing(0.31)) * energy
  const rimShift = 0.36 + 0.3 * swing(0.04) + FROM
  const rimPhase = 5.2 + 0.8 * swing(0.09)
  const outward = (t * 0.05) % 64
  const sideways = (t * 0.08) % 64
  const shift = EDGE.map(
    (_, i) => i * 3.7 + 0.6 + (i % 2 ? -0.36 : 0.36) * swing(0.047 + 0.006 * i) + FROM,
  )
  const phase = EDGE.map(
    (_, i) => i * 2.1 + 30 * (0.11 + 0.013 * i) + 0.9 * swing(0.083 + 0.007 * i),
  )
  const patch = EDGE.map((_, i) => i * 5.3 + 0.9 + 0.34 * swing(0.061 - 0.004 * i) + FROM)
  const echo = [0, 1, 2].map((i) => i * 2 + 1.2 + 0.7 * swing(0.05 + 0.01 * i))
  const put = (row: number, c: number, x: number, y: number, z: number, w: number) => {
    const at = (row * COLS + c) * 4
    out[at] = x
    out[at + 1] = y
    out[at + 2] = z
    out[at + 3] = w
  }
  for (let c = 0; c < COLS; c++) {
    const a = A0 + ((A1 - A0) * (c + 0.5)) / COLS
    const d = a - lampAt
    const lamp = (width: number) =>
      (0.075 + 1.08 * Math.exp((-d * d) / (d < 0 ? width : 0.03 + (width - 0.085) * 0.4))) * breath
    const light = lamp(0.085)
    const rim = 0.02 * (noise(a * 2.6 + rimShift) - 0.5) + 0.008 * Math.sin(a * 4 + rimPhase)
    for (let i = 0; i < FOLDS; i++) {
      const edge =
        i === 0
          ? rim
          : (0.0338 + 0.0143 * i) * (noise(a * 2.3 + shift[i]!) - 0.5) +
            (0.005 + 0.004 * i) * Math.sin(a * (3 + i * 0.7) + phase[i]!)
      let share = 0.18 + 0.82 * smooth(0.22, 0.78, noise(a * 2.1 + patch[i]!))
      if (i === 0) share = 0.55 + 0.45 * share
      const blur = Math.min(1, Math.abs(a - 0.56 + 0.06 * i) * 1.6)
      put(
        i,
        c,
        edge,
        0.001 + (0.009 + 0.004 * i) * blur * Math.sqrt(blur),
        GAIN[i]! * share * lamp(0.085 + 0.022 * i),
        DIM[i]!,
      )
    }
    const rough = ring(a * 7 + 8.5 + outward) * 0.6 + ring(a * 23 + 89.6 - sideways) * 0.4
    const reach =
      0.005 +
      (0.012 + 0.105 * rough ** 1.6 * (0.35 + 0.65 * Math.min(light, 1))) * smooth(0.24, 0.6, a)
    put(7, c, rim, light, reach, 0.02 + 0.2 * smooth(0.3, 0.62, a))
    for (let i = 0; i < 3; i++) {
      const edge =
        (0.14 + 0.04 * i) * (noise(a * 2.2 + i * 4.1 + 7) - 0.5) + 0.02 * Math.sin(a * 3 + echo[i]!)
      put(
        8 + i,
        c,
        edge,
        FAR[i]! + 0.03 * smooth(0.35, -0.2, a),
        (0.35 + 0.65 * smooth(0.1, 0.7, a)) * (1 - 0.22 * i),
        0,
      )
    }
  }
  return out
}

export async function syntax(look: Look): Promise<BuildPainter> {
  return (gl) => {
    const program = pageProgram(gl, VERTEX, FRAGMENT)
    wholePage(gl, program)
    const at = (name: string) => gl.getUniformLocation(program, name)
    const u = { size: at('size'), view: at('view'), arc: at('arc'), lod: at('lod') }
    gl.uniform1f(at('pale'), look === 'light' ? 1 : 0)
    const [edge, soft] = [gl.CLAMP_TO_EDGE, gl.LINEAR]
    texture(gl, program, 0, 'ramp', { wrap: edge, smaller: soft, larger: soft })
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 512, 1, 0, gl.RGBA, gl.FLOAT, colours())
    texture(gl, program, 1, 'silk', {
      wrap: gl.REPEAT,
      smaller: gl.LINEAR_MIPMAP_LINEAR,
      larger: soft,
    })
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, TW, TH, 0, gl.RGBA, gl.UNSIGNED_BYTE, threads())
    gl.generateMipmap(gl.TEXTURE_2D)
    // Stays bound: every frame writes it anew.
    texture(gl, program, 2, 'table', { wrap: edge, smaller: soft, larger: soft })
    const table = new Float32Array(COLS * ROWS * 4)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, COLS, ROWS, 0, gl.RGBA, gl.FLOAT, table)
    return {
      fps: 24,
      most: 1_500_000,
      draw({ width, height, box, seconds, bloom, wave, glow }) {
        const position = SCENES.syntax.focus(box.width / box.height)
        // A message sent brightens it once, an agent at work keeps it a little brighter.
        const pulse = wave < 1 ? Math.min(1, wave / 0.2) * (1 - wave) ** 1.5 : 0
        const energy = (0.4 + 0.6 * bloom) * (1 + 0.45 * pulse + 0.2 * glow)
        const scale = Math.max(width / ASPECT, height)
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          COLS,
          ROWS,
          gl.RGBA,
          gl.FLOAT,
          layOut(table, seconds, energy),
        )
        gl.uniform2f(u.size, width, height)
        gl.uniform3f(
          u.view,
          scale,
          (position[0] - 0.5) * (ASPECT - width / scale),
          (position[1] - 0.5) * (1 - height / scale),
        )
        gl.uniform4f(u.arc, ARC.x, ARC.y, ARC.r, seconds * 0.0016)
        gl.uniform1f(u.lod, Math.max(0, Math.log2((TW * 1.45) / (ARC.r * scale)) + 0.35))
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
    }
  }
}
