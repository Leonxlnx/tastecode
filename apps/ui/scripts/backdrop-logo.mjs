// Renders the gradient backdrops from the app's own logo (src/assets/logo.png): the logo's ground (its
// blue-violet field, the magenta-to-pink band and the deep navy outside it), with the white mark painted out,
// enlarged to a window and kept calm behind the pages' text. Writes src/assets/backdrop/<look>.png.
//
//   node apps/ui/scripts/backdrop-logo.mjs
//
// The pictures are made here, not by hand, so a new logo only needs this run again. No dependencies: the PNG is
// read and written with node:zlib.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const ui = path.resolve(import.meta.dirname, '..')
const SOURCE = path.join(ui, 'src', 'assets', 'logo.png')
const OUT = path.join(ui, 'src', 'assets', 'backdrop')
/** Output size: drawn stretched to the page (background-size 100% 100%), so it is never cropped or seamed. */
const W = 960
const H = 600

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

// ── the logo's ground, without the mark ──

const logo = readPng(SOURCE)
const N = logo.width
const field = new Float64Array(N * N * 3)
const hole = new Uint8Array(N * N)
for (let i = 0; i < N * N; i++) {
  const r = logo.px[i * logo.bpp]
  const g = logo.px[i * logo.bpp + 1]
  const b = logo.px[i * logo.bpp + 2]
  const a = logo.bpp === 4 ? logo.px[i * logo.bpp + 3] : 255
  field[i * 3] = r
  field[i * 3 + 1] = g
  field[i * 3 + 2] = b
  // The mark is near-white and nearly grey; the pink glow (#e394e0) is not.
  const lo = Math.min(r, g, b)
  if ((lo > 165 && Math.max(r, g, b) - lo < 70) || a < 250) hole[i] = 1
}
// Its soft edge too.
for (let pass = 0; pass < 4; pass++) {
  const grow = hole.slice()
  for (let y = 1; y < N - 1; y++)
    for (let x = 1; x < N - 1; x++)
      if (
        !hole[y * N + x] &&
        (hole[y * N + x - 1] ||
          hole[y * N + x + 1] ||
          hole[(y - 1) * N + x] ||
          hole[(y + 1) * N + x])
      )
        grow[y * N + x] = 1
  hole.set(grow)
}
// Painted out from around it: each hole pixel settles to the mean of its neighbours.
for (let i = 0; i < N * N; i++) if (hole[i]) for (let c = 0; c < 3; c++) field[i * 3 + c] = 128
for (let it = 0; it < 1500; it++) {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const i = y * N + x
      if (!hole[i]) continue
      for (let c = 0; c < 3; c++) {
        let s = 0
        let n = 0
        for (const j of [
          x > 0 ? i - 1 : -1,
          x < N - 1 ? i + 1 : -1,
          y > 0 ? i - N : -1,
          y < N - 1 ? i + N : -1,
        ]) {
          if (j < 0) continue
          s += field[j * 3 + c]
          n += 1
        }
        field[i * 3 + c] = s / n
      }
    }
}
// Soft as the logo's ground is: a wide blur takes out any trace of the mark.
function blur(src, sigma) {
  const r = Math.ceil(sigma * 3)
  const k = Array.from({ length: r * 2 + 1 }, (_, j) =>
    Math.exp(-((j - r) ** 2) / (2 * sigma * sigma)),
  )
  const ks = k.reduce((a, b) => a + b, 0)
  const pass = (from, dx, dy) => {
    const to = new Float64Array(from.length)
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++)
        for (let c = 0; c < 3; c++) {
          let s = 0
          for (let j = -r; j <= r; j++) {
            const xx = Math.min(N - 1, Math.max(0, x + j * dx))
            const yy = Math.min(N - 1, Math.max(0, y + j * dy))
            s += from[(yy * N + xx) * 3 + c] * k[j + r]
          }
          to[(y * N + x) * 3 + c] = s / ks
        }
    return to
  }
  return pass(pass(src, 1, 0), 0, 1)
}
const ground = blur(field, 7)

// ── the icon's structure, at window size ──
//
// The icon's ground is one lit disc entering from the left (violet, lighter toward its edge), bounded by one
// saturated magenta rim arc that runs from the top down the right side, with deep navy outside the rim. Its
// colours are read from the icon below; the disc is drawn as geometry so it keeps that structure at any width.

const smooth = (a, b, t) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}
const mix = (p, q, t) => p.map((v, c) => v + (q[c] - v) * t)
/** The mean of the icon's ground over a box (fractions of its side). */
const mean = (u0, v0, u1, v1) => {
  const out = [0, 0, 0]
  let n = 0
  for (let y = Math.round(v0 * (N - 1)); y <= Math.round(v1 * (N - 1)); y++)
    for (let x = Math.round(u0 * (N - 1)); x <= Math.round(u1 * (N - 1)); x++) {
      for (let c = 0; c < 3; c++) out[c] += ground[(y * N + x) * 3 + c]
      n += 1
    }
  return out.map((v) => v / n)
}
/** The most saturated pixel of the icon's ground in a box: the rim's own magenta. */
const peak = (u0, v0, u1, v1) => {
  let best = [0, 0, 0]
  let most = -1
  for (let y = Math.round(v0 * (N - 1)); y <= Math.round(v1 * (N - 1)); y++)
    for (let x = Math.round(u0 * (N - 1)); x <= Math.round(u1 * (N - 1)); x++) {
      const p = [0, 1, 2].map((c) => ground[(y * N + x) * 3 + c])
      const sat = Math.max(...p) - Math.min(...p)
      if (sat <= most) continue
      most = sat
      best = p
    }
  return best
}

/** Measured from the icon. */
// the disc's inside, left: its lightness capped a little, its hue and saturation kept
const VIOLET = mean(0.02, 0.5, 0.2, 0.9).map((v) => v * 0.62)
const MAGENTA = peak(0.4, 0.02, 0.85, 0.7) // the rim
const NAVY = mean(0.85, 0.05, 0.98, 0.4) // outside the rim
const PURPLE = mean(0.55, 0.12, 0.62, 0.2) // just outside the rim, toward the navy
// The disc's light just inside the rim, kept saturated: the icon's lavender pulled toward its violet and magenta.
const LAVENDER = mix(mean(0.3, 0.12, 0.36, 0.2), MAGENTA, 0.45).map((v) => v * 0.9)
const DEEP_VIOLET = VIOLET.map((v) => v * 0.8)
const DEEP_NAVY = NAVY.map((v) => v * 0.8)

/** The page as a box 1.7 wide, 1 high (the owner's maximized window); the disc's centre off the left, below. */
const ASPECT = 1.7
const CENTRE = [-0.15 * ASPECT, 1.2]
// The rim crosses the top edge at 60 % and the bottom edge at about 85 %, clear of the text column.
const RADIUS = Math.hypot(0.6 * ASPECT - CENTRE[0], CENTRE[1])

/** The ground of the page at (u, v) in 0..1, from the disc and its rim. */
function disc(u, v, centre = CENTRE, radius = RADIUS) {
  const s = radius - Math.hypot(u * ASPECT - centre[0], v - centre[1]) // > 0 inside the disc
  if (s >= 0) {
    let c = mix(MAGENTA, LAVENDER, smooth(0, 0.06, s))
    c = mix(c, VIOLET, smooth(0.04, 0.26, s))
    return mix(c, DEEP_VIOLET, smooth(0.5, 1.3, s))
  }
  const o = -s
  let c = mix(MAGENTA, PURPLE, smooth(0, 0.07, o))
  c = mix(c, NAVY, smooth(0.04, 0.3, o))
  return mix(c, DEEP_NAVY, smooth(0.3, 0.9, o))
}

const lin = (v) => {
  const x = v / 255
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
const luminance = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2])
/**
 * Where the pages' text sits (the centred column of the first start and New chat), the picture's luminance is
 * held low enough for body text at 4.5:1, by scaling each colour as a whole (hue and saturation kept); the limit
 * rises smoothly and widely away from the column, so it never reads as a shape.
 */
function calm(p, u, v) {
  // An oval just holding the text column; the limit then rises over more than its own size again.
  const d = Math.hypot((u - 0.5) / 0.205, (v - 0.51) / 0.31)
  const away = Math.min(1, Math.max(0, d - 0.85) / 1.8)
  const limit = 0.03 + 0.5 * smooth(0, 1, away) ** 1.2
  const l = luminance(p)
  // A soft minimum of the colour's own luminance and the limit: no crease where the limit starts to bite.
  const target = l / (1 + (l / limit) ** 2.5) ** (1 / 2.5)
  return p.map((c) => c * (target / l) ** (1 / 2.2))
}

const LOOKS = {
  logo: (u, v) => calm(disc(u, v), u, v),
  deeper: (u, v) => {
    const p = calm(disc(u, v), u, v)
    const luma = 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
    return mix(p, [luma, luma, luma], 0.18).map((c) => c * 0.67)
  },
  // The same disc and rim, the disc's centre off the bottom right: it fills most of the page from the
  // corner, its rim sweeps across the top left, and the navy lies beyond it in that corner.
  corner: (u, v) => calm(disc(u, v, [1.15 * ASPECT, 1.3], 2.05), u, v),
}

fs.mkdirSync(OUT, { recursive: true })
let seed = 20261220
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
for (const [name, look] of Object.entries(LOOKS)) {
  const rgb = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = look((x + 0.5) / W, (y + 0.5) / H)
      for (let c = 0; c < 3; c++) {
        // One step of triangular noise: below what an eye sees, enough that an 8-bit panel shows no bands.
        const v = p[c] + (rand() + rand() - 1)
        rgb[(y * W + x) * 3 + c] = Math.min(255, Math.max(0, Math.round(v)))
      }
    }
  const file = path.join(OUT, `${name}.png`)
  writePng(file, rgb, W, H)
  console.log(
    `${path.relative(ui, file)} ${W}x${H} ${Math.round(fs.statSync(file).size / 1024)} KB`,
  )
}

// ── how close it is to the icon (--compare <dir>): the page squeezed to a square beside the icon ──

const compare = process.argv.indexOf('--compare')
if (compare > 0) {
  const dir = process.argv[compare + 1]
  fs.mkdirSync(dir, { recursive: true })
  const lab = (p) => {
    const [r, g, b] = p.map(lin)
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
    const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505)
    const Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
    const Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089)
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)]
  }
  const S = 256
  const side = Buffer.alloc(S * 2 * S * 3)
  const rows = []
  for (const [name, paint] of [
    ['ground', (u, v) => disc(u, v)],
    ['logo', LOOKS.logo],
  ]) {
    const cells = []
    for (let gy = 0; gy < 4; gy++) {
      const row = []
      for (let gx = 0; gx < 4; gx++) {
        const a = [0, 0, 0]
        const b = [0, 0, 0]
        let n = 0
        for (let y = gy * 64; y < gy * 64 + 64; y += 2)
          for (let x = gx * 64; x < gx * 64 + 64; x += 2) {
            if (hole[y * N + x]) continue
            const p = paint((x + 0.5) / S, (y + 0.5) / S)
            for (let c = 0; c < 3; c++) {
              a[c] += p[c]
              b[c] += logo.px[(y * N + x) * logo.bpp + c]
            }
            n += 1
          }
        if (!n) {
          row.push('mark')
          continue
        }
        const la = lab(a.map((v) => v / n))
        const lb = lab(b.map((v) => v / n))
        row.push(Math.round(Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2])))
      }
      cells.push(row.join(' '))
    }
    rows.push(`${name} (deltaE76 per quarter, rows top to bottom): ${cells.join(' | ')}`)
  }
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const p = LOOKS.logo((x + 0.5) / S, (y + 0.5) / S)
      for (let c = 0; c < 3; c++) {
        side[(y * S * 2 + x) * 3 + c] = Math.round(p[c])
        side[(y * S * 2 + S + x) * 3 + c] = logo.px[(y * N + x) * logo.bpp + c]
      }
    }
  writePng(path.join(dir, 'overlay-icon.png'), side, S * 2, S)
  fs.writeFileSync(path.join(dir, 'overlay-deltas.txt'), rows.join('\n') + '\n')
  console.log(rows.join('\n'))
}
