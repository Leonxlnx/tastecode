import { describe, expect, it } from 'vitest'
import { checkProgram, compileFaults, fragmentShader, isSliderName } from './glsl.js'

const paint = (body: string) => `vec3 paint(vec2 uv, vec2 px, float t) {\n${body}\n}`
const reasons = (source: string) => checkProgram(source).map((one) => one.reason)

describe('a wallpaper program', () => {
  it('passes with helpers, constants, branches and counted loops', () => {
    expect(
      checkProgram(`// rain
const int DROPS = 24;
float streak(vec2 p, float n) {
  return smoothstep(0.02, 0.0, abs(fract(p.x * 40.0 + hash(vec2(n))) - 0.5)) * noise(p);
}
${paint(`  vec3 c = mix(base, accent, uv.y * 0.3);
  for (int i = 0; i < DROPS; i++) {
    if (uv.y > 0.5) c += streak(uv, float(i)) * 0.02; else c -= 0.001;
    for (int k = 8; k > 0; k -= 2) c.r += 0.0001 * float(k);
  }
  return c;`)}`),
    ).toEqual([])
  })

  it('needs paint, with its three values', () => {
    expect(reasons('float one() { return 1.0; }')[0]).toContain('vec3 paint(')
    expect(reasons('vec3 paint(vec2 uv) { return base; }')[0]).toContain('vec3 paint(')
  })

  it.each([
    ['while (true) {}', 'while'],
    ['do { uv.x += 1.0; } while (uv.x < 9.0);', 'do'],
    ['for (;;) {}', 'fixed count'],
    ['for (int i = 0; i < int(t); i++) {}', 'fixed count'],
    ['for (float f = 0.0; f < 1.0; f += 0.1) {}', 'fixed count'],
    ['for (int i = 0; i < 8; i--) {}', 'fixed count'],
    ['for (int i = 0; i < 8; i += 0) {}', 'fixed count'],
    ['for (int i = 0; i < 100000; i++) {}', 'rounds at most'],
    ['for (int i = 0; i < 8; i++) { i = 0; }', 'may not be changed'],
    ['for (int i = 0; i < 8; i++) { i--; }', 'may not be changed'],
    ['for (int i = 0; i < 8; i++) { ++i; }', 'may not be changed'],
  ])('cannot run without end: %s', (body, reason) => {
    const faults = checkProgram(paint(`${body}\nreturn base;`))
    expect(faults[0]?.reason).toContain(reason)
    expect(faults[0]?.line).toBe(2)
  })

  it('counts loops inside loops and through its own functions', () => {
    const loop = (inner: string) => `for (int i = 0; i < 400; i++) { ${inner} }`
    expect(
      reasons(paint(`float a = 0.0; ${loop('a += sin(a) * cos(a);')} return vec3(a);`)),
    ).toEqual([])
    const nested = `float a = 0.0; ${loop('for (int k = 0; k < 400; k++) { a += sin(a); }')} return vec3(a);`
    expect(reasons(paint(nested))[0]).toContain('too long')
    const called = `float slow(float a) { ${loop('a += sin(a) * cos(a);')} return a; }
${paint(`float a = 0.0; ${loop('a += slow(a);')} return vec3(a);`)}`
    expect(reasons(called)[0]).toContain('too long')
  })

  it('cannot hide what a function costs or rename a count', () => {
    expect(reasons(`float later(float a);\n${paint('return vec3(later(t));')}`)[0]).toContain(
      'later',
    )
    expect(
      reasons(
        `const int N = 4;\n${paint('int N = 900000; for (int i = 0; i < N; i++) {} return base;')}`,
      )[0],
    ).toContain('fixed count')
    expect(reasons(`void set(out int x) { x = 0; }\n${paint('return base;')}`)[0]).toContain(
      'whole number',
    )
  })

  // Each of these ran without end, or nearly, while the check counted a few rounds or none.
  it.each([
    ['a loop behind a label', 'switch (1) { case 1: for (int i = 0; i < 900000; i++) {} }'],
    ['a loop behind default', 'switch (1) { default: for (int i = 0; i < 900000; i++) {} }'],
    ['a counter written in brackets', 'for (int i = 0; i < 8; i++) { ((i)) = 0; }'],
    ['a counter stepped in brackets', 'for (int i = 0; i < 8; i++) { --(i); }'],
    ['a count hidden by a second name', 'int a = 0, N = 900000; for (int i = 0; i < N; i++) {}'],
    ['a count hidden without a value', 'int a, N; for (int i = 0; i < N; i++) {}'],
    ['a start in base eight', 'for (int i = 0777777777; i < 777777777; i++) {}'],
  ])('sees %s', (_, body) => {
    expect(reasons(`const int N = 4;\n${paint(`${body}\nreturn base;`)}`)).not.toEqual([])
  })

  it('takes a label before a loop that is counted', () => {
    expect(
      reasons(
        paint(`vec3 c = base;
  switch (int(uv.x * 2.0)) {
    case 0: for (int i = 0; i < 8; i++) c += 0.01; break;
    default: c = accent;
  }
  return c;`),
      ),
    ).toEqual([])
  })

  it('gives the compiler exactly the words it read', () => {
    const endless = 'for (int i = 0; i < 900000000; i++) {}'
    // A comment ends elsewhere for a compiler that joins lines at \\ or takes \r as a line's end.
    const hidden = [
      `// one \\\n/*\n${endless}\n// */`,
      `// one \r${endless}`,
      `/* one */ // \u2028 ${endless}`,
    ]
    for (const comment of hidden) {
      const source = paint(`${comment}\nreturn base;`)
      const shader = fragmentShader(source, [])
      // Either it is no part of what is built, or it was seen and refused.
      if (shader.includes('900000000')) expect(reasons(source), comment).not.toEqual([])
      expect(shader, comment).not.toMatch(/[\\\r]/)
    }
    expect(reasons(paint(`float a = 1.0; \\\n return base;`))[0]).toContain('does not belong')
    expect(reasons(paint('return base; /* no end'))[0]).toContain('has no end')
  })

  it('has no way around the app’s own part', () => {
    expect(reasons(`#define A 1\n${paint('return base;')}`)[0]).toContain('#')
    expect(reasons(paint('return gl_FragCoord.xyx;'))[0]).toContain('gl_FragCoord')
    expect(reasons(paint('return texture(yl_picture, uv).rgb;'))[0]).toContain('texture')
    expect(reasons(`uniform float x;\n${paint('return base;')}`)[0]).toContain('uniform')
    expect(reasons(`${paint('return base;')}\nvoid main() {}`)[0]).toContain('main')
    expect(reasons(paint('return base; $'))[0]).toContain('$')
  })

  it('never throws, whatever it is given', () => {
    for (const junk of [
      '',
      '}',
      '{{{{',
      'for',
      'for (',
      'vec3 paint(',
      'if',
      'a(b',
      'struct A { float x; };',
      ')'.repeat(400),
    ])
      expect(checkProgram(junk).length, junk).toBeGreaterThan(0)
  })
})

it('keeps the program’s own line numbers in the shader and in what the compiler says', () => {
  const shader = fragmentShader(paint('return base;'), [{ name: 'rain' }])
  expect(shader).toMatch(/^#version 300 es\n/)
  expect(shader).toContain('uniform float rain;')
  expect(shader).toContain('#line 1\nvec3 paint(')
  expect(
    compileFaults("ERROR: 0:12: 'foo' : undeclared identifier\nERROR: 0:100004: 'x' : bad\n\0"),
  ).toEqual([{ line: 12, reason: '"foo": undeclared identifier' }, { reason: '"x": bad' }])
  expect(compileFaults('')).toHaveLength(1)
})

it('ends the app’s own part with a colour that is always one', () => {
  const shader = fragmentShader(paint('return base;'), [])
  // Off by less than half a step of 256, or a flat colour would come out speckled.
  const [, off] = /\(hash\(gl_FragCoord\.xy\) - 0\.5\) \* ([\d.]+) \/ 255\.0/.exec(shader) ?? []
  expect(Number(off)).toBeLessThan(1)
  expect(shader).toContain('uniform float yl_shade;')
})

it('takes only names for sliders a program can hold', () => {
  for (const name of ['rain', 'glowSize', 'a1']) expect(isSliderName(name), name).toBe(true)
  for (const name of [
    'Rain',
    '1a',
    'time',
    'noise',
    'vec3',
    'main',
    'a_b',
    '',
    'gl',
    'textureX',
    'a'.repeat(30),
  ])
    expect(isSliderName(name), name).toBe(name === 'gl')
})
