import type { Look } from '../../../theme'
import { pageProgram, type BuildPainter } from '../live'
import { SCENES } from '../scenes'
import { AIR } from './horizon-light'
import { texture, wholePage } from './paint'

/**
 * Horizon, alive: the edge of the air at dusk, seen from high up. The light comes from a small table
 * (horizon-light.ts); everything on it is drawn from one noise tile. The picture is a page of 16 to 10
 * and a window shows a part of it exactly like `object-fit: cover` does, so at 0 seconds it lies on the
 * still pixel for pixel. It moves less than a pixel a second.
 */

const PAGE = 1.6
/** Where the edge of the air lies in the page (heights of it) and where the sun is. */
const EDGE = { apexX: 0.16, apexY: 0.815, radius: 3.4, km: 135, sun: 0.8, spread: 2.4 }
/** The exposure and how much of each thing the air shows. */
const FILM = { ev: 0.5, thin: 0.85, nd: 0.24, ice: 4.5, fill: 1.6, rays: 0.42, night: 1.35 }

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D lut;    // light of the limb: x tangent height, y azimuth from the sun
uniform sampler2D noise;  // three tileable noises (mean 0, deviation 1) and a white one
uniform vec4 table;       // first height, height span, last azimuth, azimuth exponent
uniform vec2 cells;       // columns of the table and one over them
uniform vec4 disc;        // centre x, y, radius (page heights), km per page height
uniform vec4 sun;         // direction of the sun along the limb (radians), azimuth per screen radian, its sine, its cosine
uniform vec3 view;        // page position of the top left corner, page heights per pixel
uniform float bottom, time, pale, ev, thin, nd, ice, fill, rays, night;
out vec4 colour;

vec4 N(float x, float y) { return texture(noise, vec2(x, y)); }

float across(float az) { return pow(clamp(az / table.z, 0.0, 1.0), table.w); }
vec3 limb(float h, float az) { return max(texture(lut, vec2((h - table.x) / table.y, across(az))).rgb, 0.0); }
// The same table read through a cubic, so no step of it shows in the wide bands.
vec3 limbSmooth(float h, float az) {
  float y = across(az), x = (h - table.x) / table.y * cells.x - 0.5, i = floor(x), f = x - i, e = 1.0 - f;
  float w0 = e * e * e / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec3 a = texture(lut, vec2((i - 0.5 + w1 / (w0 + w1)) * cells.y, y)).rgb, b = texture(lut, vec2((i + 1.5 + w3 / (w2 + w3)) * cells.y, y)).rgb;
  return max(a * (w0 + w1) + b * (w2 + w3), 0.0);
}

// Exposure, a stock balanced for warm light whose shadows stay blue, and a long shoulder.
vec3 print(vec3 c, float h, vec3 add) {
  c *= ev * 0.0042 * (1.0 - (1.0 - nd) * smoothstep(7.0, 21.0, h)); // a graduated filter keeps the ember the hottest thing
  float l = dot(c, vec3(0.2, 0.7, 0.1));
  c = vec3(1.62 * c.r + 0.03 * c.b, c.g + 0.02 * c.b, mix(0.96, 0.6, smoothstep(0.0, 0.22, l)) * c.b + 0.03 * c.r);
  c.b -= 0.38 * max(0.0, c.b - 1.6 * max(c.r, c.g));
  c.g += 0.32 * max(0.0, min(c.r, c.b) - c.g);
  vec3 k = clamp((c * (2.45 * c + 0.05)) / (c * (2.4 * c + 0.62) + 0.14), 0.0, 1.0);
  k += (vec3(0.0017, 0.0022, 0.0048) + add) * (1.0 - k);
  return mix(12.92 * k, 1.055 * pow(k, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, k));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, bottom - gl_FragCoord.y) * view.z + view.xy, d = p - disc.xy;
  float r = length(d), a = atan(d.x, -d.y), s = a * disc.z; // s: length along the limb, page heights
  float h = (r - disc.z) * disc.w;                          // tangent height, km
  float az = abs(a - sun.x) * sun.y, T = time, w = view.z * disc.w;

  // The air is not even: every shell sags and lifts a little along the limb.
  float sag = N(s * 0.09 + T * 0.0006, 0.31).b * 0.55 + N(s * 0.31 - T * 0.0011, h * 0.0021 + 0.7).r * 0.3;
  float hs = h + sag * 1.9 * smoothstep(2.0, 26.0, h) * (1.0 - smoothstep(60.0, 95.0, h));
  hs = min(hs, 26.0) + max(hs - 26.0, 0.0) * thin; // through a long lens the thin air reaches far up
  vec3 c = limbSmooth(hs, az);

  // Laminae: haze lies in sheets a kilometre or two thick, hundreds long, never quite level and never everywhere.
  float lie = hs + s * 2.4, some = smoothstep(-0.9, 1.4, N(s * 0.21 - T * 0.0005, hs * 0.012 + 0.4).b);
  float sheet = N(s * 0.05 + T * 0.0004, lie * 0.0165).r * 0.66 + some * (N(s * 0.09 - T * 0.0007 + 0.4, lie * 0.047).r * 0.6 + N(s * 0.07 + T * 0.0005 + 0.7, hs * 0.11).r * 0.3);
  c *= exp(-0.42 * smoothstep(3.0, 10.0, h) * (1.0 - smoothstep(22.0, 50.0, h)) * sheet);

  // Shadows of far weather fan out from the sun under the edge and break the bands.
  vec2 q = d - vec2(sun.z, -sun.w) * (disc.z - 0.42);
  float way = atan(q.x, -q.y);
  float ray = N(way * 0.42 + 0.2, 0.13 + T * 0.0002).b * 0.7 + N(way * 1.3 + 0.6, 0.4 - T * 0.0003).b * 0.4;
  c *= 1.0 - rays * smoothstep(5.0, 22.0, h) * (1.0 - smoothstep(55.0, 90.0, h)) * smoothstep(-0.5, 1.5, ray);

  // Ice at the edge of space: a hair of silver along the last shell of air, rippled below it.
  float top = 96.0 + 0.9 * N(s * 0.13 + T * 0.0008, 0.52).b, under = top - h;
  float back = 5.2 * sqrt(max(0.0, under / 6400.0));
  float rip = N(s * 0.42 + back * 1.1 + T * 0.0016, back * 1.4 - s * 0.15).g * 0.6 + N(s * 1.3 - back * 0.7, back * 4.1 + T * 0.002).g * 0.4;
  float veil = smoothstep(-0.6, 0.9, under) * (exp(-under / 8.0) * (0.10 + 0.95 * smoothstep(-0.5, 2.0, rip)) + 0.5 * exp(-under * under * 0.5));
  veil *= (0.25 + 0.75 * smoothstep(-0.9, 1.3, N(s * 0.16 + 0.63 + T * 0.0005, 0.9).b)) * exp(-az * 1.1);
  c += vec3(0.30, 0.50, 1.0) * veil * 9.0 * ice;

  // The night side: a deck of cloud, seen flatter and flatter toward the edge, lit from the sun's side.
  float th = acos(clamp(r / disc.z, 0.0, 1.0)), near = smoothstep(0.05, 0.28, th);
  vec2 g = vec2(a * 1.9 + T * 0.0004, th * 1.9 + T * 0.0009);
  g += N(g.x * 0.8 + 0.3, g.y * 0.8 + 0.6).br * vec2(0.03, 0.022); // cells of cloud in wide drifts
  vec2 l = normalize(vec2(sun.x - a, -0.13)) * 0.0075;
  float wide = N(g.x, g.y * 1.3).r, cell = N(g.x * 2.3 + 0.3, g.y * 3.1).r, lee = N((g.x + l.x) * 2.3 + 0.3, (g.y + l.y) * 3.1).r;
    float relief = near * clamp((cell - lee) * 1.5, -1.0, 1.0) * smoothstep(-0.9, 0.9, wide), cover = smoothstep(-1.0, 1.7, (wide * 0.8 + cell * 0.45) * near);
  vec3 ground = limb(9.0, az) * vec3(1.0, 0.52, 0.16) * (0.014 + 0.30 * max(relief, 0.0) * cover) * exp(-th * 10.0)
    + (limb(30.0, az * 0.55) * vec3(0.28, 0.55, 0.9) * 0.042 * exp(-th * 2.4) + vec3(0.5, 1.6, 3.5) * night * near) * (0.25 + 0.75 * cover) * (1.0 + 0.8 * relief);

  // Weather standing on the edge, dark against the light; its thin rims let the ember through.
  float drift = s + T * 0.0007;
  float tow = 3.2 + 1.5 * N(drift * 0.45, 0.77).r + 0.8 * N(drift * 1.9, 0.21).r;
  float body = tow - h + 0.6 * N(drift * 1.6, h * 0.034).r + 0.26 * N(drift * 4.3, h * 0.04).r;
  float solid = smoothstep(-w - 0.1, w + 0.1, body) * (1.0 - 0.6 * exp(-max(body, 0.0) * 3.2));
  float far = smoothstep(-1.2, 1.6, tow * 0.75 + 5.5 - h + 1.8 * N(drift * 0.9 + 0.43, h * 0.018 + 0.5).r);
  c *= 1.0 - vec3(0.36, 0.46, 0.5) * far;
  c *= mix(vec3(1.0), vec3(0.95, 0.6, 0.5), smoothstep(-1.0, 0.6, body));

  vec3 o;
  float up = max(h, 0.0);
  if (pale < 0.5) {
    // The last air glows a little under its edge; past it there are stars.
    vec3 add = vec3(0.0016, 0.0034, 0.0098) * fill * smoothstep(-0.8, 1.2, under) * exp(-max(under, 0.0) / 34.0) * (0.35 + 0.65 * exp(-az * 0.9));
    if (h > 84.0) {
      vec2 grid = p * 46.0; ivec2 at = ivec2(floor(grid));
      float u = texelFetch(noise, at & 511, 0).a, v = texelFetch(noise, (at + ivec2(97, 13)) & 511, 0).a, z = texelFetch(noise, (at + ivec2(31, 211)) & 511, 0).a;
      vec2 off = (grid - vec2(at) - 0.15 - 0.7 * vec2(v, z)) / 46.0;
      float dot1 = max(0.6 * view.z, 0.00042), flux = pow(u, 26.0) * smoothstep(-0.9, 1.1, N(p.x * 0.6, p.y * 0.9 + 0.2).b) * min(1.0, 0.0008 / dot1);
      add += mix(vec3(1.0, 0.85, 0.7), vec3(0.76, 0.86, 1.0), v) * 0.42 * flux * exp(-dot(off, off) / (2.0 * dot1 * dot1)) * smoothstep(-3.0, -16.0, under);
    }
    o = print(mix(c, ground + limb(min(h, 0.0) - 1.0, az) * vec3(0.42, 0.30, 0.22), solid), up, add);
  } else {
    // The light key: the same air in the morning. Where the night is black the page is pale; the
    // ember is a warmth in it, the ice is white and the weather on the edge is blue mist.
    vec3 k = print(c * 1.1, up, vec3(0.0));
    k.g = mix(k.g, k.r, 0.34 * smoothstep(0.0, 0.25, k.r - k.b));
    float m = max(k.r, max(k.g, k.b));
    vec3 paper = mix(vec3(0.980, 0.972, 0.960), vec3(0.880, 0.918, 0.968), smoothstep(6.0, 92.0, h));
    paper = mix(paper, vec3(0.835, 0.882, 0.950), smoothstep(0.8, -0.8, under) * 0.8);
    o = paper * mix(vec3(1.0), k / m, 0.52 * smoothstep(0.04, 0.95, m));
    o = mix(o, vec3(1.0), min(0.85, veil * 1.5));
    o = mix(o, vec3(0.80, 0.835, 0.905), 0.30 * far * (1.0 - 0.6 * exp(-az * 3.0)));
    vec3 mist = mix(vec3(0.610, 0.665, 0.785), vec3(0.905, 0.930, 0.966), 1.0 - exp(min(h, 0.0) / 10.0 - max(body, 0.0) * 0.05)) + vec3(0.060, 0.054, 0.042) * relief + 0.05 * (cover - 0.5) * near;
    mist = mix(mist, vec3(0.905, 0.775, 0.735), 0.55 * exp(-az * 2.6) * exp(min(h, 0.0) / 7.0));
    mist = mix(mist, vec3(1.0, 0.90, 0.79), 0.6 * max(relief, 0.0) * exp(-th * 4.0) * exp(-az * 1.4));
    o = mix(o, mist, solid);
  }

  // Grain, finest in the blacks, and a last dither so no step of the screen shows.
  float lum = dot(o, vec3(0.3, 0.6, 0.1));
  ivec2 f = ivec2(gl_FragCoord.xy);
  float g1 = texelFetch(noise, f & 511, 0).a, g2 = texelFetch(noise, (f + ivec2(173, 311)) & 511, 0).a, g3 = texelFetch(noise, (f + ivec2(401, 97)) & 511, 0).a;
  o += (g1 + g2 - 1.0) * mix(0.007 + 0.034 * lum * (1.0 - lum), 0.010, pale) + (vec3(g2, g3, g1) - 0.5) / 255.0;
  colour = vec4(o, 1.0);
}`

const SIZE = 512
type Layer = { cells: number; g: Float32Array }

/**
 * A tileable tile of three quiet noises (mean 0, deviation 1) and a white one. About a quarter of a
 * second of work, done a few rows at a time so no frame of the page is late. Made once a session.
 */
let tile: Promise<Float32Array> | undefined
async function noiseTile() {
  const n = SIZE
  let seed = 7
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const layer = (cells: number): Layer => {
    const g = new Float32Array(cells * cells * 2)
    for (let i = 0; i < cells * cells; i++) {
      const a = rnd() * 6.28318
      g[i * 2] = Math.cos(a)
      g[i * 2 + 1] = Math.sin(a)
    }
    return { cells, g }
  }
  const perlin = ({ cells, g }: Layer, u: number, v: number) => {
    const x = u * cells
    const y = v * cells
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const fx = x - xi
    const fy = y - yi
    const at = (i: number, j: number) => {
      const row = (((yi + j) % cells) + cells) % cells
      const k = row * cells + ((((xi + i) % cells) + cells) % cells)
      return g[k * 2]! * (fx - i) + g[k * 2 + 1]! * (fy - j)
    }
    const s = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    const t = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    const [a, b, c, d] = [at(0, 0), at(1, 0), at(0, 1), at(1, 1)]
    return a + (b - a) * s + (c - a) * t + (a - b - c + d) * s * t
  }
  const stack = (base: number, octaves: number) =>
    Array.from({ length: octaves }, (_, i) => layer(base << i))
  const fbm = (layers: Layer[], x: number, y: number, gain: number, ridge = false) => {
    let sum = 0
    let a = 1
    let w = 0
    for (const one of layers) {
      const v = perlin(one, x, y)
      sum += a * (ridge ? 0.5 - Math.abs(v) * 1.6 : v)
      w += a
      a *= gain
    }
    return sum / w
  }
  const [A, B, C, W] = [stack(4, 7), stack(6, 6), stack(3, 5), stack(4, 4)]
  const out = new Float32Array(n * n * 4)
  let from = performance.now()
  for (let y = 0; y < n; y++) {
    if (performance.now() - from > 6) {
      await new Promise((done) => setTimeout(done, 4))
      from = performance.now()
    }
    for (let x = 0; x < n; x++) {
      const u = x / n
      const v = y / n
      const k = (y * n + x) * 4
      const wx = fbm(W, u, v, 0.5)
      const wy = fbm(W, u + 0.37, v + 0.61, 0.5)
      out[k] = fbm(A, u, v, 0.52)
      out[k + 1] = fbm(B, u + wx * 0.12, v + wy * 0.12, 0.55, true)
      out[k + 2] = fbm(C, u, v, 0.45)
      out[k + 3] = rnd()
    }
  }
  for (let c = 0; c < 3; c++) {
    let mean = 0
    let spread = 0
    for (let i = c; i < out.length; i += 4) mean += out[i]!
    mean /= n * n
    for (let i = c; i < out.length; i += 4) spread += (out[i]! - mean) ** 2
    spread = Math.sqrt(spread / (n * n))
    for (let i = c; i < out.length; i += 4) out[i] = (out[i]! - mean) / spread
  }
  return out
}

/** Smaller copies by hand: half floats cannot be drawn to, or mipmapped, everywhere. */
function mipmaps(gl: WebGL2RenderingContext, noise: Float32Array) {
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, SIZE, SIZE, 0, gl.RGBA, gl.FLOAT, noise)
  let last = noise
  for (let n = SIZE, level = 1; n > 1; n >>= 1, level++) {
    const q = n >> 1
    const next = new Float32Array(q * q * 4)
    for (let y = 0; y < q; y++)
      for (let x = 0; x < q; x++)
        for (let c = 0; c < 4; c++) {
          const i = (y * 2 * n + x * 2) * 4 + c
          next[(y * q + x) * 4 + c] =
            (last[i]! + last[i + 4]! + last[i + n * 4]! + last[i + n * 4 + 4]!) / 4
        }
    gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA16F, q, q, 0, gl.RGBA, gl.FLOAT, next)
    last = next
  }
}

function lightTable() {
  const words = new Uint16Array(Uint8Array.from(atob(AIR.data), (c) => c.charCodeAt(0)).buffer)
  const out = new Float32Array(AIR.rows * AIR.columns * 4).fill(1)
  for (let i = 0; i < AIR.rows * AIR.columns; i++)
    for (let c = 0; c < 3; c++) {
      const v = (words[i * 3 + c]! / 65535 - 0.1) / 0.9
      out[i * 4 + c] = Math.max(0, Math.sign(v) * v ** 4 * 1000)
    }
  return out
}

export async function horizon(look: Look): Promise<BuildPainter> {
  const noise = await (tile ??= noiseTile())
  return (gl) => {
    const program = pageProgram(gl, VERTEX, FRAGMENT)
    wholePage(gl, program)
    const at = (name: string) => gl.getUniformLocation(program, name)
    const [edge, soft] = [gl.CLAMP_TO_EDGE, gl.LINEAR]
    texture(gl, program, 0, 'lut', { wrap: edge, smaller: soft, larger: soft })
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA16F,
      AIR.columns,
      AIR.rows,
      0,
      gl.RGBA,
      gl.FLOAT,
      lightTable(),
    )
    texture(gl, program, 1, 'noise', {
      wrap: gl.REPEAT,
      smaller: gl.LINEAR_MIPMAP_LINEAR,
      larger: soft,
    })
    mipmaps(gl, noise)
    const fine = gl.getExtension('EXT_texture_filter_anisotropic')
    if (fine) gl.texParameterf(gl.TEXTURE_2D, fine.TEXTURE_MAX_ANISOTROPY_EXT, 8)
    gl.uniform4f(at('table'), AIR.from, AIR.to - AIR.from, (AIR.angle * Math.PI) / 180, 1 / 1.3)
    gl.uniform2f(at('cells'), AIR.columns, 1 / AIR.columns)
    const sun = Math.asin(((EDGE.sun - EDGE.apexX) * PAGE) / EDGE.radius)
    gl.uniform4f(at('disc'), EDGE.apexX * PAGE, EDGE.apexY + EDGE.radius, EDGE.radius, EDGE.km)
    gl.uniform4f(at('sun'), sun, EDGE.spread, Math.sin(sun), Math.cos(sun))
    gl.uniform1f(at('pale'), look === 'light' ? 1 : 0)
    for (const [name, value] of Object.entries(FILM)) gl.uniform1f(at(name), value)
    const u = { view: at('view'), bottom: at('bottom'), time: at('time') }
    return {
      fps: 15,
      most: 2300000,
      draw({ width, height, box, seconds }) {
        const [x, y] = SCENES.horizon.focus(box.width / box.height)
        const scale = Math.max(width / PAGE, height)
        gl.uniform3f(u.view, (PAGE - width / scale) * x, (1 - height / scale) * y, 1 / scale)
        gl.uniform1f(u.bottom, height)
        gl.uniform1f(u.time, seconds)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
    }
  }
}
