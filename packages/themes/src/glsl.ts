/**
 * A theme's wallpaper program: one GLSL function, `vec3 paint(vec2 uv, vec2 px, float t)`, put
 * into a whole fragment shader here. Before it ever reaches a graphics card it is read through:
 * every loop has a fixed, small number of rounds, and the work one point costs is counted, so no
 * program can keep the card busy without end. The interface then measures it as well (wallpaper
 * worker), because counting says nothing about how fast a computer is.
 */

/** Names a program finds ready; a slider may not take them. */
export const PROGRAM_NAMES = {
  size: 'vec2, the page in CSS pixels',
  time: 'float, seconds',
  pointer: 'vec2, the pointer from 0 to 1, or -1 when it is away',
  dark: 'bool, whether the dark look is on',
  base: 'vec3, the page’s colour',
  text: 'vec3',
  accent: 'vec3',
  card: 'vec3',
} as const

export const PROGRAM_HELPERS = {
  hash: 'float hash(vec2 p), an even random value 0-1',
  noise: 'float noise(vec2 p), smooth noise 0-1',
  fbm: 'float fbm(vec2 p), five layers of noise 0-1',
  dither: 'float dither(vec2 px, float v, float steps), v in few steps with an ordered pattern',
  picture: 'vec3 picture(vec2 uv), the theme’s picture, covering the page',
} as const

/** What one point may cost, in words of the program run for it. */
export const PROGRAM_WORK = 120_000
const MAX_ROUNDS = 512
const MAX_DEPTH = 3
/** How deep statements may sit in each other, loops or not. */
const MAX_NEST = 60
/** How many `else if` may follow an `if`; a compiler may put each one inside the one before. */
const MAX_BRANCHES = 200
/** The largest number a loop's head may hold: far from where a whole number wraps round. */
const MAX_COUNT = 1_000_000

export type ProgramFault = { line?: number; reason: string }

type Token = { text: string; line: number }
type Tokens = { tokens: Token[]; faults: ProgramFault[] }
type Measured = { faults: ProgramFault[]; work: number }

const FORBIDDEN = {
  while: '"while" is not allowed: a loop needs a fixed count, such as for (int i = 0; i < 8; i++).',
  do: '"do" is not allowed: a loop needs a fixed count, such as for (int i = 0; i < 8; i++).',
  main: 'The app writes main itself; write vec3 paint(vec2 uv, vec2 px, float t).',
  uniform: '"uniform" is not needed: the values are there already, and sliders by their name.',
  attribute: '"attribute" is not allowed.',
  varying: '"varying" is not allowed.',
  layout: '"layout" is not allowed.',
  precision: '"precision" is set already.',
  discard: '"discard" is not allowed: return a colour for every point.',
  buffer: '"buffer" is not allowed.',
} satisfies Record<string, string>
const isForbidden = (word: string): word is keyof typeof FORBIDDEN => Object.hasOwn(FORBIDDEN, word)

/**
 * A program without its comments; the line breaks stay, so a fault's line is the file's own. This
 * is what is checked and also what is built: a compiler that ends a comment elsewhere (it joins
 * lines at a \) would otherwise find a loop where the check saw none.
 */
const bare = (source: string) =>
  source
    .replace(/\r\n?/g, '\n')
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) => comment.replace(/[^\n]/g, ' '))

function tokenize(source: string): Tokens {
  const faults: ProgramFault[] = []
  const tokens: Token[] = []
  const text = bare(source)
  const open = text.indexOf('/*')
  if (open >= 0) {
    const line = text.slice(0, open).split('\n').length
    return { tokens, faults: [{ line, reason: 'The comment that starts with /* has no end.' }] }
  }
  const pattern =
    /\n|[ \t]+|[A-Za-z_]\w*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[uUfF]?|0[xX][\da-fA-F]+|<<=|>>=|&&|\|\||\^\^|[+\-*/%&|^=!<>]=|\+\+|--|<<|>>|[-+*/%&|^~!=<>?:;,.(){}[\]]/y
  let line = 1
  let from = 0
  while (from < text.length) {
    pattern.lastIndex = from
    const match = pattern.exec(text)
    if (!match) {
      const char = text[from]!
      faults.push({
        line,
        reason:
          char === '#'
            ? 'Lines that start with # (#define, #version, #extension) are not allowed; use const and functions.'
            : `The character ${JSON.stringify(char)} does not belong in a program.`,
      })
      return { tokens, faults }
    }
    from = pattern.lastIndex
    if (match[0] === '\n') line += 1
    else if (match[0].trim()) tokens.push({ text: match[0], line })
  }
  return { tokens, faults }
}

/** The work of a program's `paint`, or what is wrong with it. */
function measure(tokens: readonly Token[]): Measured {
  const faults: ProgramFault[] = []
  const costs = new Map<string, number>([
    ['hash', 20],
    ['noise', 90],
    ['fbm', 520],
    ['dither', 60],
    ['picture', 30],
  ])
  const at = (i: number) => tokens[i]?.text ?? ''
  const line = (i: number) => tokens[Math.min(i, tokens.length - 1)]?.line ?? 1
  const fail = (i: number, reason: string) => {
    if (faults.length < 8) faults.push({ line: line(i), reason })
  }
  /** The index after the bracket that closes the one at `i`. */
  const close = (i: number, open: string, shut: string) => {
    let depth = 0
    for (let k = i; k < tokens.length; k += 1) {
      if (at(k) === open) depth += 1
      else if (at(k) === shut && (depth -= 1) === 0) return k + 1
    }
    return tokens.length
  }
  const words = (from: number, to: number) => {
    let cost = 0
    for (let k = from; k < to; k += 1) {
      cost += 1
      if (at(k + 1) === '(') cost += costs.get(at(k)) ?? 0
    }
    return cost
  }

  /** Whether the name at `k` is written to there, in whatever brackets it stands: `(i) = 0`. */
  const written = (k: number) => {
    let [before, after] = [k - 1, k + 1]
    while (at(before) === '(' && at(after) === ')') {
      before -= 1
      after += 1
    }
    return (
      /^(?:[-+*/%&|^]|<<|>>)?=$|^(?:\+\+|--)$/.test(at(after)) || /^(?:\+\+|--)$/.test(at(before))
    )
  }

  // A count may have a name, as long as that name is one number everywhere: nothing else is called
  // so, not behind a comma either (`int a = 0, N = 9;`).
  const named = new Map<string, string>()
  const listed = new Set<string>()
  let round = 0
  tokens.forEach(({ text }, k) => {
    if (text === '(' || text === '[') round += 1
    else if (text === ')' || text === ']') round -= 1
    else if (round <= 0 && at(k - 1) === ',') listed.add(text)
  })
  tokens.forEach((_, i) => {
    if (at(i) !== 'const' || at(i + 1) !== 'int' || at(i + 3) !== '=' || at(i + 5) !== ';') return
    const name = at(i + 2)
    const again = tokens.some(
      ({ text }, k) =>
        text === name && k !== i + 2 && (/^(?:u?int|float)$/.test(at(k - 1)) || written(k)),
    )
    if (/^\d+$/.test(at(i + 4)) && !again && !listed.has(name)) named.set(name, at(i + 4))
  })

  /** The loops that were counted; one that was not is refused at the end. */
  const counted = new Set<number>()
  const rounds = (i: number, end: number): number => {
    counted.add(i)
    // for ( int i = 0 ; i < 8 ; i ++ )
    const head = tokens.slice(i + 2, end - 1).map(({ text }) => named.get(text) ?? text)
    const shape =
      /^int (\w+) = (-?) ?(0|[1-9]\d*) ; (\w+) (<|<=|>|>=) (-?) ?(0|[1-9]\d*) ; (.*)$/.exec(
        head.join(' '),
      )
    const wrong = () => {
      fail(i, 'A loop needs a fixed count written as numbers, such as for (int i = 0; i < 8; i++).')
      return 1
    }
    if (!shape) return wrong()
    const [
      ,
      name = '',
      minus = '',
      start = '',
      tested,
      test = '',
      negative = '',
      stop = '',
      step = '',
    ] = shape
    if (tested !== name) return wrong()
    const escaped = name.replace(/\W/g, '')
    const by = new RegExp(
      `^(?:(\\+\\+|--) ${escaped}|${escaped} (\\+\\+|--)|${escaped} (\\+=|-=) ([1-9]\\d*))$`,
    ).exec(step)
    if (!by) return wrong()
    const up = !(by[1] ?? by[2] ?? by[3] ?? '').startsWith('-')
    const size = by[4] === undefined ? 1 : Number(by[4])
    if (up !== test.startsWith('<')) return wrong()
    if ([start, stop, by[4] ?? '1'].some((one) => Number(one) > MAX_COUNT)) return wrong()
    const from = Number(start) * (minus ? -1 : 1)
    const to = Number(stop) * (negative ? -1 : 1)
    const count = Math.ceil((Math.abs(to - from) + (test.endsWith('=') ? 1 : 0)) / size)
    if ((up ? to < from : to > from) || count === 0) return 0
    if (count > MAX_ROUNDS) {
      fail(i, `A loop may run ${MAX_ROUNDS} rounds at most; this one runs ${count}.`)
      return 1
    }
    return count
  }

  /**
   * Refuses a loop whose body (from `i` to `end`) writes to what counts its rounds, wherever that
   * stands: a statement, the head of an if or a switch, a label, an index. An inner loop that
   * declares the name anew counts with its own.
   */
  const keeps = (name: string, i: number, end: number) => {
    for (let k = i; k < end; k += 1) {
      if (at(k) === 'for' && at(k + 1) === '(' && at(k + 3) === name) k = close(k + 1, '(', ')')
      if (at(k) === name && at(k - 1) !== '.' && written(k))
        fail(k, `"${name}" counts the rounds of a loop and may not be changed inside it.`)
    }
  }

  const statement = (i: number, depth: number, nest: number): [number, number] => {
    const word = at(i)
    if (nest > MAX_NEST) {
      fail(i, `Blocks may sit in each other ${MAX_NEST} deep at most.`)
      return [tokens.length, 0]
    }
    if (word === '{') {
      let cost = 0
      let k = i + 1
      while (k < tokens.length && at(k) !== '}') {
        const [next, more] = statement(k, depth, nest + 1)
        cost += more
        k = Math.max(next, k + 1)
      }
      return [k + 1, cost]
    }
    if (word === 'case' || word === 'default') {
      let k = i
      while (k < tokens.length && at(k) !== ':' && at(k) !== ';' && at(k) !== '}') k += 1
      return [at(k) === '}' ? k : k + 1, words(i, k)]
    }
    if (word === 'for') {
      if (at(i + 1) !== '(') return [i + 1, 1]
      const end = close(i + 1, '(', ')')
      if (depth >= MAX_DEPTH) fail(i, `Loops may sit in each other ${MAX_DEPTH} deep at most.`)
      const count = rounds(i, end)
      const [next, cost] = statement(end, depth + 1, nest + 1)
      keeps(at(i + 3), end, next)
      return [next, (cost + 6) * count]
    }
    if (word === 'if' || word === 'switch') {
      let from = i
      let cost = 0
      for (let branches = 0; ; branches += 1) {
        if (branches > MAX_BRANCHES) {
          fail(from, `An "if" may have ${MAX_BRANCHES} "else if" at most.`)
          return [tokens.length, cost]
        }
        const end = at(from + 1) === '(' ? close(from + 1, '(', ')') : from + 1
        const [next, more] = statement(end, depth, nest + 1)
        cost += words(from, end) + more
        if (word === 'switch' || at(next) !== 'else') return [next, cost]
        // `else if` goes on beside the first one, however many follow.
        if (at(next + 1) !== 'if') {
          const [after, last] = statement(next + 1, depth, nest + 1)
          return [after, cost + last]
        }
        from = next + 1
      }
    }
    let k = i
    let round = 0
    while (k < tokens.length) {
      const text = at(k)
      if (text === '(' || text === '[') round += 1
      else if (text === ')' || text === ']') round -= 1
      else if (text === ';' && round <= 0) break
      else if (text === '}' && round <= 0) return [k, words(i, k)]
      k += 1
    }
    return [k + 1, words(i, k)]
  }

  let paint = false
  let i = 0
  while (i < tokens.length) {
    const start = i
    while (i < tokens.length && at(i) !== '{' && at(i) !== ';' && at(i) !== '(') i += 1
    if (at(i) === '(' && at(i - 1) !== '=' && !tokens.slice(start, i).some((t) => t.text === '=')) {
      const name = at(i - 1)
      const params = tokens.slice(i + 1, close(i, '(', ')') - 1).map((token) => token.text)
      i = close(i, '(', ')')
      if (/\b(?:out|inout) (?:(?:high|medium|low)p )?u?int\b/.test(params.join(' ')))
        fail(i - 1, 'A function may not write to a whole number it is given (out int).')
      if (at(i) === '{') {
        const [next, cost] = statement(i, 0, 0)
        if (name === 'paint') {
          const kinds = params.filter((word) => word === 'vec2' || word === 'float').join(' ')
          if (at(start) !== 'vec3' || kinds !== 'vec2 vec2 float')
            fail(start, 'paint has to be: vec3 paint(vec2 uv, vec2 px, float t).')
          paint = true
        }
        costs.set(name, Math.max(cost, costs.get(name) ?? 0))
        i = next
        continue
      }
      // A function announced ahead of its body would hide what it costs.
      fail(start, `Write the function "${name}" out before it is used.`)
      while (i < tokens.length && at(i) !== ';') i += 1
    } else if (at(i) === '{') i = close(i, '{', '}')
    else while (i < tokens.length && at(i) !== ';') i += 1
    i += 1
  }
  // Wherever a loop hides, one that was not counted is not run.
  tokens.forEach(({ text }, k) => {
    if (text === 'for' && !counted.has(k))
      fail(k, 'A loop stands on its own, such as for (int i = 0; i < 8; i++) { ... }.')
  })
  if (!paint && faults.length === 0)
    faults.push({ reason: 'It has no function vec3 paint(vec2 uv, vec2 px, float t).' })
  const work = costs.get('paint') ?? 0
  if (work > PROGRAM_WORK)
    faults.push({
      reason: `It works too long on every point (${Math.ceil((work / PROGRAM_WORK) * 10) / 10} times what is allowed): use fewer rounds in its loops.`,
    })
  return { faults, work }
}

/** Everything that keeps a program from being run; empty when it may be. */
export function checkProgram(source: string): ProgramFault[] {
  const { tokens, faults } = tokenize(source)
  if (faults.length > 0) return faults
  for (const { text, line } of tokens) {
    if (isForbidden(text)) faults.push({ line, reason: FORBIDDEN[text] })
    else if (/^(?:gl_|yl_|webgl_)|__/.test(text))
      faults.push({ line, reason: `The name "${text}" is not free to use.` })
    else if (/^(?:i|u)?(?:sampler|image)|^texture|^texel|^dFd|^fwidth$/.test(text))
      faults.push({
        line,
        reason: `"${text}" is not there. picture(uv) reads the theme’s picture.`,
      })
    if (faults.length >= 8) return faults
  }
  if (faults.length > 0) return faults
  return measure(tokens).faults
}

const HELPERS = `
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float fbm(vec2 p) {
  float sum = 0.0;
  float share = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += share * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    share *= 0.5;
  }
  return sum / 0.96875;
}
float dither(vec2 px, float v, float steps) {
  ivec2 c = ivec2(floor(px)) & 7;
  int x = c.x ^ c.y;
  int m = ((x & 1) << 5) | ((c.y & 1) << 4) | ((x & 2) << 2) | ((c.y & 2) << 1) | ((x & 4) >> 1) | ((c.y & 4) >> 2);
  float n = max(steps, 1.0);
  return clamp(floor(v * n + (float(m) + 0.5) / 64.0) / n, 0.0, 1.0);
}
vec3 picture(vec2 uv) {
  vec2 have = max(yl_picture_size, vec2(1.0));
  float page = size.x / max(size.y, 1.0);
  float own = have.x / have.y;
  vec2 fit = page > own ? vec2(1.0, own / page) : vec2(page / own, 1.0);
  return textureLod(yl_picture, (uv - 0.5) * fit + 0.5, 0.0).rgb;
}
`

/**
 * The whole fragment shader (WebGL 2) around a program that passed `checkProgram`. The shade behind
 * the page's text (backdrop.css draws the same over a picture) is laid on here, where a colour is
 * not yet one of 256 steps; what comes out is then broken up by less than half a step. A slow
 * gradient near black shows no rings that way, and a flat colour stays exactly that colour.
 */
export function fragmentShader(source: string, sliders: readonly { name: string }[]): string {
  return `#version 300 es
precision highp float;
precision highp int;
uniform vec2 yl_pixels;
uniform vec2 yl_picture_size;
uniform highp sampler2D yl_picture;
uniform vec2 size;
uniform float time;
uniform vec2 pointer;
uniform bool dark;
uniform vec3 base;
uniform vec3 text;
uniform vec3 accent;
uniform vec3 card;
uniform float yl_shade;
${sliders.map(({ name }) => `uniform float ${name};\n`).join('')}out vec4 yl_out;
${HELPERS}
#line 1
${bare(source)}
#line 100000
void main() {
  vec2 yl_uv = gl_FragCoord.xy / yl_pixels;
  vec3 yl_c = paint(yl_uv, yl_uv * size, time);
  bool yl_bad = any(isnan(yl_c)) || any(isinf(yl_c));
  yl_c = yl_bad ? base : clamp(yl_c, 0.0, 1.0);
  float yl_far = length((yl_uv - vec2(0.5, 0.48)) / vec2(0.44, 0.64));
  float yl_calm = mix(mix(1.0, 0.88, min(yl_far * 2.0, 1.0)), 0.35, clamp(yl_far * 2.0 - 1.0, 0.0, 1.0));
  yl_c = mix(yl_c, base, yl_calm * yl_shade);
  yl_out = vec4(yl_c + (hash(gl_FragCoord.xy) - 0.5) * 0.98 / 255.0, 1.0);
}
`
}

/** A compiler's own words about a program, as faults with the program's lines. */
export function compileFaults(log: string): ProgramFault[] {
  const faults: ProgramFault[] = []
  for (const row of log.replaceAll('\0', '').split('\n')) {
    const match = /^ERROR:\s*\d+:(\d+):\s*(.+)$/.exec(row.trim())
    if (!match) continue
    const line = Number(match[1])
    faults.push({
      ...(line < 100_000 ? { line } : {}),
      reason: match[2]!.replace(/^'([^']*)' : /, '"$1": ').trim(),
    })
    if (faults.length === 5) break
  }
  return faults.length > 0 ? faults : [{ reason: 'The graphics card could not build it.' }]
}

const RESERVED = new Set([
  ...Object.keys(PROGRAM_NAMES),
  ...Object.keys(PROGRAM_HELPERS),
  ...Object.keys(FORBIDDEN),
  ...'paint uv px t const in out inout float int uint bool true false void if else for switch case default break continue return struct flat smooth centroid invariant lowp mediump highp vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log exp2 log2 sqrt inversesqrt abs sign floor trunc round roundEven ceil fract mod modf min max clamp mix step smoothstep isnan isinf length distance dot cross normalize faceforward reflect refract matrixCompMult outerProduct transpose determinant inverse lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual any all not active filter input output common partition template this resource goto inline public static extern external interface long short double half fixed unsigned superp sizeof cast namespace using sample patch subroutine union enum typedef class volatile coherent restrict readonly writeonly noinline asm'.split(
    ' ',
  ),
])

/** Whether a slider may be called so: it becomes a value of the program. */
export const isSliderName = (name: string) =>
  /^[a-z][A-Za-z0-9]{0,23}$/.test(name) &&
  !RESERVED.has(name) &&
  // `constructor`, `valueOf`: every object has these, so a slider's value could not be told apart.
  !(name in Object.prototype) &&
  !/^(?:gl|yl|webgl)_|^(?:i|u)?(?:sampler|image)|^texture|^texel|^dFd|^fwidth$/.test(name)
