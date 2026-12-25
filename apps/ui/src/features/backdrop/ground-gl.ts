import { shownLook } from '../../theme'
import { BLUE_NOISE } from './bluenoise'
import { TABLE, type Framing } from './ground'
import { pageProgram, type Painter } from './live'

/**
 * The gradient wallpaper drawn live: one full-page triangle and one fragment shader that reads the
 * icon's measured colour-by-distance-and-angle table (ground.ts, made from the icon by
 * scripts/backdrop-logo.mjs) and a 64 px blue-noise tile. Colour is worked in OKLab in floating
 * point and only the last step rounds to 8 bit, through the noise, so no band shows.
 *
 * Alive (live.ts), it breathes (the bands swell and ease back), the light wanders along the arc and the
 * centre drifts; it answers the app: a soft wave of light out through the bands for a message sent, a
 * calm steady light while an agent works, light arriving on a first paint. No loop in the shader, two
 * texture reads a pixel.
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

/** The icon's ground, framed as `framing()` says at that moment. */
export function groundPainter(gl: WebGL2RenderingContext, framing: () => Framing): Painter {
  const program = pageProgram(gl, VERTEX, FRAGMENT)
  const at = (name: string) => gl.getUniformLocation(program, name)
  const u = {
    size: at('size'),
    centre: at('centre'),
    k: at('k'),
    turn: at('turn'),
    light: at('light'),
    wave: at('wave'),
    glow: at('glow'),
    pale: at('pale'),
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const corner = gl.getAttribLocation(program, 'p')
  gl.enableVertexAttribArray(corner)
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)

  const texture = (unit: number, filter: number) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
  }
  texture(0, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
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
  texture(1, gl.NEAREST)
  const noise = Uint8Array.from(atob(BLUE_NOISE), (c) => c.charCodeAt(0))
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, noise)
  gl.uniform1i(at('lut'), 0)
  gl.uniform1i(at('noise'), 1)
  const rad = Math.PI / 180
  gl.uniform4f(at('table'), TABLE.dr, TABLE.rows, TABLE.t0 * rad, TABLE.dt * TABLE.columns * rad)

  return {
    draw({ width, height, seconds, bloom, wave, glow }) {
      const f = framing()
      const tau = Math.PI * 2
      // Breathing: the bands swell and ease back (17 s); the light wanders along the arc (41 s);
      // the centre drifts (53 s and 37 s). All small: it is the same picture, alive.
      const breathe = 1 + 0.018 * Math.sin((tau * seconds) / 17)
      const wander = 4 * Math.sin((tau * seconds) / 41) * rad
      const light = 0.35 + 0.65 * bloom
      const swell = 0.9 + 0.1 * bloom
      gl.uniform2f(u.size, width, height)
      gl.uniform2f(
        u.centre,
        width / 2 + (f.x + 0.012 * Math.sin((tau * seconds) / 53)) * height,
        (f.y + 0.01 * Math.cos((tau * seconds) / 37)) * height,
      )
      gl.uniform1f(u.k, f.scale / height / breathe / swell)
      gl.uniform1f(u.turn, f.turn * rad + wander)
      gl.uniform1f(u.light, light)
      gl.uniform1f(u.pale, shownLook() === 'light' ? 1 : 0)
      // The wave: a front of light from inside the disc out past the band, quick to come, slow to go.
      gl.uniform3f(
        u.wave,
        120 + 300 * wave,
        30,
        wave < 1 ? Math.min(1, wave / 0.15) * (1 - wave) ** 1.5 : 0,
      )
      gl.uniform1f(u.glow, glow)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}
