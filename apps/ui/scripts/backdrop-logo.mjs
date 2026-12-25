// The gradient wallpaper, measured from the app's own icon (src/assets/logo.png), not painted.
//
//   node apps/ui/scripts/backdrop-logo.mjs
//
// The icon's ground is a radial picture: bands of colour by distance from a centre just off its left edge,
// a little below the middle. This script
//   1. masks the white mark and converts the ground to OKLab,
//   2. finds that centre: the point around which the colour varies least along each ring,
//   3. measures the colour by distance and angle around it (a table of 2 icon px by 4 degrees, smoothed; where the
//      icon has no pixels, each ring's own mean colour),
//   4. writes the table and the framings to src/features/backdrop/ground.ts (the wallpaper's shader reads it),
//   5. renders each framing as a still at 1280 x 800 in floating point, converted to 8 bit with blue-noise
//      dithering, to src/assets/backdrop/<look>.png (the first paint and the picture under Dither). The app keeps
//      them as WebP (quality 92): gradient-left (logo), gradient-right and gradient-low (horizon).
// A new icon only needs this run again. No dependencies: the PNG is read and written with node:zlib.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const ui = path.resolve(import.meta.dirname, '..')
const SOURCE = path.join(ui, 'src', 'assets', 'logo.png')
const OUT = path.join(ui, 'src', 'assets', 'backdrop')
const TABLE = path.join(ui, 'src', 'features', 'backdrop', 'ground.ts')
/** The stills: the first paint before the shader draws, and the picture Dither redraws. */
const W = 1280
const H = 800

// ── PNG in and out ──

function readPng(file) {
  const buf = fs.readFileSync(file)
  let pos = 8
  let width = 0
  let height = 0
  let type = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const kind = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      if (data[8] !== 8) throw new Error('only 8-bit PNG')
      type = data[9]
    } else if (kind === 'IDAT') idat.push(data)
    else if (kind === 'IEND') break
    pos += 12 + len
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0
  if (!bpp) throw new Error('only RGB or RGBA PNG')
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const px = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0
      const b = y > 0 ? px[(y - 1) * stride + x] : 0
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      const pred = [0, a, b, (a + b) >> 1, paeth][f]
      px[y * stride + x] = (row[x] + pred) & 255
    }
  }
  return { width, height, bpp, px }
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc = (b) => {
  let c = -1
  for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(kind, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(kind, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}
function writePng(file, rgb, width, height) {
  const stride = width * 3
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 1 // Sub: the fine noise compresses better as differences
    for (let x = 0; x < stride; x++) {
      const v = rgb[y * stride + x]
      const left = x >= 3 ? rgb[y * stride + x - 3] : 0
      raw[y * (stride + 1) + 1 + x] = (v - left) & 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
  fs.writeFileSync(file, png)
}

// ── OKLab ──

const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toSrgb = (x) => {
  const c = Math.min(1, Math.max(0, x))
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
}
function oklab(r8, g8, b8) {
  const r = toLin(r8 / 255)
  const g = toLin(g8 / 255)
  const b = toLin(b8 / 255)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
/** OKLab to sRGB 0-1 (not yet quantised). */
function srgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

// ── 1. the icon's ground, without the mark ──

const logo = readPng(SOURCE)
const N = logo.width
const lab = new Float64Array(N * N * 3)
let mark = new Uint8Array(N * N)
for (let i = 0; i < N * N; i++) {
  const p = logo.px.subarray(i * logo.bpp, i * logo.bpp + 3)
  const [L, a, b] = oklab(p[0], p[1], p[2])
  lab.set([L, a, b], i * 3)
  const x = i % N
  const y = (i / N) | 0
  const inBox = x > N * 0.23 && x < N * 0.78 && y > N * 0.2 && y < N * 0.78
  // The mark: near-white and nearly colourless, in the middle of the icon.
  if (inBox && L > 0.86 && Math.hypot(a, b) < 0.08) mark[i] = 1
}
const grow = (m, times) => {
  for (let t = 0; t < times; t++) {
    const n = m.slice()
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const i = y * N + x
        if (m[i]) continue
        if (
          (x > 0 && m[i - 1]) ||
          (x < N - 1 && m[i + 1]) ||
          (y > 0 && m[i - N]) ||
          (y < N - 1 && m[i + N])
        )
          n[i] = 1
      }
    m = n
  }
  return m
}
const shrink = (m, times) =>
  grow(
    m.map((v) => 1 - v),
    times,
  ).map((v) => 1 - v)
mark = shrink(grow(mark, 3), 3)
// Its holes (the hourglass inside the mark is tinted by it): everything not reachable from the border.
{
  const out = new Uint8Array(N * N)
  const stack = []
  for (let i = 0; i < N; i++) stack.push(i, (N - 1) * N + i, i * N, i * N + N - 1)
  while (stack.length) {
    const i = stack.pop()
    if (out[i] || mark[i]) continue
    out[i] = 1
    const x = i % N
    if (x > 0) stack.push(i - 1)
    if (x < N - 1) stack.push(i + 1)
    if (i >= N) stack.push(i - N)
    if (i < N * (N - 1)) stack.push(i + N)
  }
  mark = out.map((v) => 1 - v)
}
// Its soft edge and shadow.
mark = grow(mark, 6)
// The icon tile's own glassy edge (a faint light line a few px in) is not its ground: left out.
const EDGE = Math.round(N * 0.047)
const ground = []
for (let y = EDGE; y < N - EDGE; y++)
  for (let x = EDGE; x < N - EDGE; x++) if (!mark[y * N + x]) ground.push(y * N + x)

// ── 2. the centre: the colour varies least along each ring around it ──

function ringVariance(cx, cy) {
  const bins = new Map()
  for (const i of ground) {
    const r = Math.hypot((i % N) + 0.5 - cx, ((i / N) | 0) + 0.5 - cy)
    const k = (r / 2) | 0
    let b = bins.get(k)
    if (!b) bins.set(k, (b = new Float64Array(7)))
    b[0]++
    for (let c = 0; c < 3; c++) {
      const v = lab[i * 3 + c]
      b[1 + c] += v
      b[4 + c] += v * v
    }
  }
  let sum = 0
  for (const b of bins.values())
    for (let c = 0; c < 3; c++) sum += b[4 + c] - (b[1 + c] * b[1 + c]) / b[0]
  return sum / ground.length
}
let best = [Infinity, 0, 0]
for (let cx = -400; cx < 200; cx += 10)
  for (let cy = 100; cy < 700; cy += 10) {
    const v = ringVariance(cx, cy)
    if (v < best[0]) best = [v, cx, cy]
  }
for (let cx = best[1] - 10; cx <= best[1] + 10; cx++)
  for (let cy = best[2] - 10; cy <= best[2] + 10; cy++) {
    const v = ringVariance(cx, cy)
    if (v < best[0]) best = [v, cx, cy]
  }
const [residual, CX, CY] = best
let total = 0
{
  const mean = [0, 0, 0]
  for (const i of ground) for (let c = 0; c < 3; c++) mean[c] += lab[i * 3 + c] / ground.length
  for (const i of ground)
    for (let c = 0; c < 3; c++) total += (lab[i * 3 + c] - mean[c]) ** 2 / ground.length
}
console.log(
  `centre (${CX}, ${CY}) of ${N} px; ring variance ${residual.toFixed(5)} of ${total.toFixed(5)} (${((residual / total) * 100).toFixed(1)} % left)`,
)

// ── 3. colour by distance and angle ──

const DR = 2
const DT = 4
const TMIN = -130
const TMAX = 110
const RMAX = 560
const NR = RMAX / DR
const NT = (TMAX - TMIN) / DT
const sum = new Float64Array(NR * NT * 3)
const weight = new Float64Array(NR * NT)
for (const i of ground) {
  const x = (i % N) + 0.5 - CX
  const y = ((i / N) | 0) + 0.5 - CY
  const ri = Math.hypot(x, y) / DR - 0.5
  const ti = ((Math.atan2(y, x) * 180) / Math.PI - TMIN) / DT - 0.5
  const r0 = Math.floor(ri)
  const t0 = Math.floor(ti)
  for (const [dr, wr] of [
    [0, 1 - (ri - r0)],
    [1, ri - r0],
  ])
    for (const [dt, wt] of [
      [0, 1 - (ti - t0)],
      [1, ti - t0],
    ]) {
      const a = Math.min(NR - 1, Math.max(0, r0 + dr))
      const b = Math.min(NT - 1, Math.max(0, t0 + dt))
      const w = wr * wt
      weight[a * NT + b] += w
      for (let c = 0; c < 3; c++) sum[(a * NT + b) * 3 + c] += w * lab[i * 3 + c]
    }
}
/** Separable Gaussian over the table (edges held), `stride` values per cell. */
function smooth(src, stride, sr, st) {
  const kernel = (s) => {
    const n = Math.ceil(s * 4)
    const k = Array.from({ length: 2 * n + 1 }, (_, i) => Math.exp(-((i - n) ** 2) / (2 * s * s)))
    const t = k.reduce((p, q) => p + q, 0)
    return { n, k: k.map((v) => v / t) }
  }
  const pass = (from, sigma, alongR) => {
    const { n, k } = kernel(sigma)
    const to = new Float64Array(from.length)
    for (let r = 0; r < NR; r++)
      for (let t = 0; t < NT; t++)
        for (let c = 0; c < stride; c++) {
          let v = 0
          for (let j = -n; j <= n; j++) {
            const rr = alongR ? Math.min(NR - 1, Math.max(0, r + j)) : r
            const tt = alongR ? t : Math.min(NT - 1, Math.max(0, t + j))
            v += k[j + n] * from[(rr * NT + tt) * stride + c]
          }
          to[(r * NT + t) * stride + c] = v
        }
    return to
  }
  return pass(pass(src, sr, true), st, false)
}
// Each ring's own mean colour: what the table falls back to where the icon has no pixels at that angle.
const ring = new Float64Array(NR * 3)
{
  const has = []
  for (let r = 0; r < NR; r++) {
    let w = 0
    const s = [0, 0, 0]
    for (let t = 0; t < NT; t++) {
      w += weight[r * NT + t]
      for (let c = 0; c < 3; c++) s[c] += sum[(r * NT + t) * 3 + c]
    }
    if (w > 0) {
      has.push(r)
      for (let c = 0; c < 3; c++) ring[r * 3 + c] = s[c] / w
    }
  }
  for (let r = 0; r < NR; r++) {
    if (has.includes(r)) continue
    const lo = has.filter((h) => h < r).at(-1)
    const hi = has.find((h) => h > r)
    for (let c = 0; c < 3; c++)
      ring[r * 3 + c] =
        lo === undefined
          ? ring[hi * 3 + c]
          : hi === undefined
            ? ring[lo * 3 + c]
            : ring[lo * 3 + c] + ((ring[hi * 3 + c] - ring[lo * 3 + c]) * (r - lo)) / (hi - lo)
  }
}
const PRIOR = 0.02
const num = smooth(sum, 3, 1, 1.2)
const den = smooth(weight, 1, 1, 1.2)
const table = new Float64Array(NR * NT * 3)
for (let r = 0; r < NR; r++)
  for (let t = 0; t < NT; t++)
    for (let c = 0; c < 3; c++) {
      const i = r * NT + t
      table[i * 3 + c] = (num[i * 3 + c] + PRIOR * ring[r * 3 + c]) / (den[i] + PRIOR)
    }
/** The table at icon distance r and angle th (degrees), bilinear. */
function at(r, th) {
  const ri = Math.min(NR - 1, Math.max(0, r / DR - 0.5))
  const ti = Math.min(NT - 1, Math.max(0, (th - TMIN) / DT - 0.5))
  const r0 = Math.min(NR - 2, Math.floor(ri))
  const t0 = Math.min(NT - 2, Math.floor(ti))
  const fr = ri - r0
  const ft = ti - t0
  const out = [0, 0, 0]
  for (let c = 0; c < 3; c++) {
    const v = (a, b) => table[(a * NT + b) * 3 + c]
    out[c] =
      (v(r0, t0) * (1 - ft) + v(r0, t0 + 1) * ft) * (1 - fr) +
      (v(r0 + 1, t0) * (1 - ft) + v(r0 + 1, t0 + 1) * ft) * fr
  }
  return out
}
{
  let e = 0
  const errs = []
  for (const i of ground) {
    const x = (i % N) + 0.5 - CX
    const y = ((i / N) | 0) + 0.5 - CY
    const p = at(Math.hypot(x, y), (Math.atan2(y, x) * 180) / Math.PI)
    const d = Math.hypot(p[0] - lab[i * 3], p[1] - lab[i * 3 + 1], p[2] - lab[i * 3 + 2]) * 100
    e += d
    errs.push(d)
  }
  errs.sort((a, b) => a - b)
  console.log(
    `table vs icon ground: dE(OKLab x 100) mean ${(e / ground.length).toFixed(2)}, median ${errs[errs.length >> 1].toFixed(2)}, p95 ${errs[Math.floor(errs.length * 0.95)].toFixed(2)}`,
  )
}

// ── 3b. seen at window size ──
//
// Enlarged twenty times, three things the icon gets away with at 256 px read wrong, so the table is graded
// (measured above before this step; the difference to the icon after it is printed below):
//  - its cream band (L 0.77, chroma 0.09) reads as grey "mud" next to the saturated bands: chroma is held to at
//    least CREAM in the light part of the band, hue and lightness kept;
//  - the faint texture inside the violet disc becomes cloudy blotches: the inside is smoothed more;
//  - where the pink darkens into the navy it mixes through plum and brown: it turns to indigo instead,
//    and that fall is drawn wider than in the icon so it is a glow, not an edge.
const CREAM = 0.17
const INDIGO = (-88 * Math.PI) / 180
{
  const soft = smooth(table, 3, 4, 8)
  for (let r = 0; r < NR; r++) {
    const rr = (r + 0.5) * DR
    const inner = Math.min(1, Math.max(0, (185 - rr) / 60))
    for (let t = 0; t < NT; t++) {
      const i = (r * NT + t) * 3
      for (let c = 0; c < 3; c++) table[i + c] += (soft[i + c] - table[i + c]) * inner
      const L = table[i]
      let C = Math.hypot(table[i + 1], table[i + 2])
      let h = Math.atan2(table[i + 2], table[i + 1])
      // The cream glows: chroma held up where the band is light.
      const light = Math.min(1, Math.max(0, (L - 0.5) / 0.14))
      C += (Math.max(C, CREAM) - C) * light
      // Outside the band, where the pink darkens into navy, it turns to indigo instead of passing
      // through plum and brown: hue toward indigo, chroma kept up while it falls.
      if (rr > 215) {
        const dusk = Math.min(1, Math.max(0, (0.6 - L) / 0.25))
        h += Math.atan2(Math.sin(INDIGO - h), Math.cos(INDIGO - h)) * dusk
        C = Math.max(C, 0.14 * dusk * Math.min(1, Math.max(0, (L - 0.2) / 0.12)))
      }
      table[i + 1] = C * Math.cos(h)
      table[i + 2] = C * Math.sin(h)
    }
  }
  // Across angles the icon's ground varies only a little, but where its pixels run out (its corners)
  // that variation breaks into blotches at window size: it is smoothed over about 16 degrees.
  {
    const wide = smooth(table, 3, 0.5, 4)
    for (let i = 0; i < table.length; i++) table[i] += (wide[i] - table[i]) * 0.75
  }
  // ... and the bands blend into each other a little more, so they read as one glow, not stripes.
  {
    const soft = smooth(table, 3, 3, 0.5)
    for (let i = 0; i < table.length; i++) table[i] += (soft[i] - table[i]) * 0.6
  }
  // Beyond the ring the icon's navy is a deep indigo (L 0.25, chroma 0.06), and only a corner of it. At
  // window size that field is most of the page: it is held a little lighter and bluer (L 0.30, chroma
  // 0.11), a lit night sky rather than a dead dark, still far below what white text needs.
  for (let r = 0; r < NR; r++) {
    const rr = (r + 0.5) * DR
    if (rr < 240) continue
    const far = Math.min(1, (rr - 240) / 70)
    for (let t = 0; t < NT; t++) {
      const i = (r * NT + t) * 3
      const L = table[i]
      const C = Math.hypot(table[i + 1], table[i + 2])
      const h = Math.atan2(table[i + 2], table[i + 1])
      const L2 = L + (Math.max(L, 0.3) - L) * far
      const C2 = C + (Math.max(C, 0.11) - C) * far
      const h2 = h + Math.atan2(Math.sin(INDIGO - h), Math.cos(INDIGO - h)) * 0.5 * far
      table[i] = L2
      table[i + 1] = C2 * Math.cos(h2)
      table[i + 2] = C2 * Math.sin(h2)
    }
  }
  // The fall from the pink into the navy is short in the icon (40 px of 256); at window size it reads
  // as an edge. Beyond the band it is drawn FALL times as wide, so the light fades behind the page.
  const FROM = 235
  const FALL = 2.2
  const graded = table.slice()
  for (let r = 0; r < NR; r++) {
    const rr = (r + 0.5) * DR
    if (rr <= FROM) continue
    const src = Math.min(NR - 1, (FROM + (rr - FROM) / FALL) / DR - 0.5)
    const r0 = Math.floor(src)
    const f = src - r0
    for (let t = 0; t < NT; t++)
      for (let c = 0; c < 3; c++)
        table[(r * NT + t) * 3 + c] =
          graded[(r0 * NT + t) * 3 + c] * (1 - f) +
          graded[(Math.min(NR - 1, r0 + 1) * NT + t) * 3 + c] * f
  }
  let e = 0
  for (const i of ground) {
    const x = (i % N) + 0.5 - CX
    const y = ((i / N) | 0) + 0.5 - CY
    const p = at(Math.hypot(x, y), (Math.atan2(y, x) * 180) / Math.PI)
    e += Math.hypot(p[0] - lab[i * 3], p[1] - lab[i * 3 + 1], p[2] - lab[i * 3 + 2]) * 100
  }
  console.log(`graded table vs icon ground: dE mean ${(e / ground.length).toFixed(2)}`)
}

// ── 4. the framings: where the icon's centre sits relative to the page ──
//
// x: from the page's middle, in page heights (negative: to the left); y: from the top, in page heights;
// scale: icon px per page height (larger shows more of the icon: more navy, thinner bands); turn: degrees the
// picture is turned (positive: clockwise). Content is centred, so the band keeps its place next to it at any
// width.
const FRAMINGS = {
  logo: { x: -0.45, y: 1.27, scale: 340, turn: -30 },
  right: { x: 0.45, y: 1.27, scale: 340, turn: -75 },
  horizon: { x: 0, y: 2.1, scale: 180, turn: -45 },
}

{
  const words = new Uint16Array(NR * NT * 3)
  for (let i = 0; i < NR * NT; i++) {
    words[i * 3] = Math.round(Math.min(1, Math.max(0, table[i * 3])) * 65535)
    words[i * 3 + 1] = Math.round(Math.min(1, Math.max(0, table[i * 3 + 1] + 0.5)) * 65535)
    words[i * 3 + 2] = Math.round(Math.min(1, Math.max(0, table[i * 3 + 2] + 0.5)) * 65535)
  }
  const bytes = Buffer.from(words.buffer)
  fs.writeFileSync(
    TABLE,
    `// Made by scripts/backdrop-logo.mjs from src/assets/logo.png; run it again instead of editing.
//
// The icon's ground as colour by distance and angle around its centre: OKLab, 16 bit per value
// (L, a + 0.5, b + 0.5), rows by distance (${DR} icon px each), columns by angle (${DT} degrees from ${TMIN}).

/** The ring centre in icon px (the icon is ${N} px). */
export const CENTRE = { x: ${CX}, y: ${CY}, size: ${N} } as const
export const TABLE = {
  rows: ${NR},
  columns: ${NT},
  /** Icon px per row. */
  dr: ${DR},
  /** Degrees per column and the first column's angle. */
  dt: ${DT},
  t0: ${TMIN},
  data: '${bytes.toString('base64')}',
} as const

export interface Framing {
  /** The centre from the page's middle, in page heights. */
  x: number
  /** The centre from the page's top, in page heights. */
  y: number
  /** Icon px per page height. */
  scale: number
  /** Degrees the picture is turned. */
  turn: number
}
export const FRAMINGS = ${JSON.stringify(FRAMINGS, null, 2).replace(/"(\w+)":/g, '$1:')} as const satisfies Record<string, Framing>
`,
  )
  console.log(`${path.relative(ui, TABLE)} ${Math.round(fs.statSync(TABLE).size / 1024)} KB`)
}

// ── 5. the stills: floating point, then 8 bit with blue noise ──

const noise = Buffer.from(
  fs
    .readFileSync(path.join(ui, 'src', 'features', 'backdrop', 'bluenoise.ts'), 'utf8')
    .match(/'([^']+)'/)[1],
  'base64',
)
const thresholds = [
  [0, 0],
  [17, 31],
  [41, 7],
]
fs.mkdirSync(OUT, { recursive: true })
for (const [name, f] of Object.entries(FRAMINGS)) {
  const rgb = Buffer.alloc(W * H * 3)
  const k = f.scale / H
  const cx = W / 2 + f.x * H
  const cy = f.y * H
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - cy
      let th = (Math.atan2(dy, dx) * 180) / Math.PI - f.turn
      th = ((th + 540) % 360) - 180
      const p = srgb(...at(Math.hypot(dx, dy) * k, th))
      for (let c = 0; c < 3; c++) {
        const [oy, ox] = thresholds[c]
        const n = noise[((y + oy) & 63) * 64 + ((x + ox) & 63)] / 256
        rgb[(y * W + x) * 3 + c] = Math.min(255, Math.max(0, Math.floor(p[c] * 255 + n)))
      }
    }
  const file = path.join(OUT, `${name}.png`)
  writePng(file, rgb, W, H)
  console.log(
    `${path.relative(ui, file)} ${W}x${H} ${Math.round(fs.statSync(file).size / 1024)} KB`,
  )
}

// ── how the page's text reads on each framing (printed, not written) ──
{
  const lum = (p) => {
    const c = srgb(...p).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  }
  // Boxes in page heights from the page's middle (x) and top (y), at the start page's 1.52 aspect.
  const boxes = {
    heading: [-0.25, 0.25, 0.27, 0.33],
    note: [-0.42, 0.42, 0.34, 0.37],
    firstStart: [-0.4, 0.35, 0.25, 0.75],
  }
  for (const [name, f] of Object.entries(FRAMINGS)) {
    const out = []
    for (const [box, [x0, x1, y0, y1]] of Object.entries(boxes)) {
      let worst = Infinity
      for (let y = y0; y <= y1; y += 0.01)
        for (let x = x0; x <= x1; x += 0.01) {
          const dx = x - f.x
          const dy = y - f.y
          let th = (Math.atan2(dy, dx) * 180) / Math.PI - f.turn
          th = ((th + 540) % 360) - 180
          // White text, except the note: the page's secondary grey (#a1a1a6, luminance 0.355).
          const text = box === 'note' ? 0.355 : 1
          worst = Math.min(
            worst,
            (text + 0.05) / (lum(at(Math.hypot(dx, dy) * f.scale, th)) + 0.05),
          )
        }
      out.push(`${box} ${worst.toFixed(2)}`)
    }
    console.log(`text on ${name}: ${out.join(', ')}`)
  }
}
