import { pageProgram, type BuildPainter } from '../live'
import { SCENES } from '../scenes'
import { map, texture, wholePage } from './paint'
import type { Look } from '../../../theme'

/**
 * Horizon, alive: a sea of cloud under the last light, seen from high up. The picture itself was worked
 * out once, offline; this moves it, and the still that is already on the page is all it reads. It is a
 * page of 16 to 10 and a window shows a part of it exactly like `object-fit: cover` does, so at 0
 * seconds it lies on the still pixel for pixel. Near clouds sway by a few pixels, far ones hardly, the
 * thin ice slides the other way; nothing moves faster than half a pixel a second.
 */

const PAGE = 1.6
/**
 * Where the edge of the earth runs in the picture (its highest point and its radius, in page heights)
 * and the place of the sun along it. The same numbers the picture was made with.
 */
const EDGE = { apexX: 0.16, apexY: 0.785, radius: 3.8 }

const VERTEX = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec3 edge;  // centre x, y, radius (page heights)
uniform vec3 view;  // page position of the top left corner, page heights per pixel
uniform float bottom, time, light;
out vec4 colour;

// A slow swell without a visible beat, from -1 to 1; it is measured from where it stood at time 0.
float swell(float x, float t) { return 0.5 * sin(x + t * 0.090) + 0.3 * sin(x * 1.7 + 2.1 - t * 0.057) + 0.2 * sin(x * 2.9 + 4.4 + t * 0.131); }
float moved(float x) { return swell(x, time) - swell(x, 0.0); }

void main() {
  vec2 p = vec2(gl_FragCoord.x, bottom - gl_FragCoord.y) * view.z + view.xy, d = p - edge.xy;
  float r = length(d), s = atan(d.x, -d.y) * edge.z, below = edge.z - r;
  vec2 up = d / r, along = vec2(-up.y, up.x);

  // Weather far away hardly moves, near weather more; the thin ice in the light slides the other way.
  float sea = 0.0007 + 0.0062 * smoothstep(0.0, 0.24, below);
  float ice = 0.0034 * smoothstep(0.0, 0.10, -below) * (1.0 - smoothstep(0.30, 0.46, -below));
  vec2 way = along * (sea * moved(s * 2.1 + below * 9.0) - ice * moved(s * 1.6 - below * 5.0 + 1.0))
    + up * sea * 0.35 * moved(s * 4.0 + below * 14.0 + 2.0);
  vec3 c = texture(picture, (p + way) * vec2(1.0 / 1.6, 1.0), -0.6).rgb;

  // The light wanders along the edge and over the tops of the clouds.
  float glow = exp(-max(-below, 0.0) * 5.0) * exp(-max(below, 0.0) * 3.0);
  c *= 1.0 + mix(0.13, 0.022, light) * glow * moved(s * 2.4 + 0.6 + below * 3.0);

  // Stars flicker, each in its own time.
  if (light < 0.5 && -below > 0.3) {
    vec2 cell = floor(p * 46.0);
    float own = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
    c *= 1.0 + 0.4 * smoothstep(0.10, 0.24, max(c.r, c.b)) * (sin(time * (0.7 + own) + own * 40.0) - sin(own * 40.0));
  }
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  colour = vec4(c + (grain - 0.5) / 255.0, 1.0);
}`

export async function horizon(look: Look): Promise<BuildPainter> {
  const still = await map(SCENES.horizon.still[look])
  return (gl) => {
    const program = pageProgram(gl, VERTEX, FRAGMENT)
    wholePage(gl, program)
    texture(gl, program, 0, 'picture', {
      wrap: gl.CLAMP_TO_EDGE,
      smaller: gl.LINEAR_MIPMAP_LINEAR,
      larger: gl.LINEAR,
    })
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, still)
    gl.generateMipmap(gl.TEXTURE_2D)
    const at = (name: string) => gl.getUniformLocation(program, name)
    gl.uniform3f(at('edge'), EDGE.apexX * PAGE, EDGE.apexY + EDGE.radius, EDGE.radius)
    gl.uniform1f(at('light'), look === 'light' ? 1 : 0)
    const u = { view: at('view'), bottom: at('bottom'), time: at('time') }
    return {
      fps: 15,
      most: 3200000,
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
