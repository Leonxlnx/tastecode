import type { Look } from '../../../theme'
import darkBack from '../../../assets/backdrop/clouds-dark-back.webp'
import darkFront from '../../../assets/backdrop/clouds-dark-front.webp'
import darkMap from '../../../assets/backdrop/clouds-dark-map.webp'
import lightBack from '../../../assets/backdrop/clouds-light-back.webp'
import lightFront from '../../../assets/backdrop/clouds-light-front.webp'
import lightMap from '../../../assets/backdrop/clouds-light-map.webp'
import { pageProgram, type BuildPainter } from '../live'
import { SCENES } from '../scenes'
import { light, map, texture, wholePage, type Triple } from './paint'

/**
 * Clouds, alive: two layers of one picture, the far clouds and the near ones, drift a few pixels
 * against each other, and light finds its way over the lit parts. The map says how: sunlight in red,
 * nearness in blue, glow in its alpha. The bare sky is not in the pictures but computed here, so it
 * has no steps at any size. At 0 seconds nothing has moved yet: it is the still picture.
 */

interface Sky {
  /** Colours by height above the horizon: toward the sun, and away from it. */
  sunward: [number, string][]
  away: [number, string][]
  /** Where the horizon and the sun are, in shares of the picture. */
  horizon: number
  sun: number
  /** The glow around lit edges, and how much of it. */
  glow: Triple
  bloom: number
}
const SKIES: Record<Look, Sky> = {
  dark: {
    sunward: [
      [0, '#ffd9c4'],
      [0.018, '#ffbe9c'],
      [0.05, '#bd7567'],
      [0.1, '#885861'],
      [0.17, '#494867'],
      [0.3, '#182a52'],
      [0.52, '#071129'],
      [0.8, '#020409'],
    ],
    away: [
      [0, '#94747e'],
      [0.035, '#626782'],
      [0.1, '#364770'],
      [0.22, '#152950'],
      [0.45, '#07112a'],
      [0.8, '#020408'],
    ],
    horizon: 0.79,
    sun: 0.7217,
    glow: [1, 0.5, 0.52],
    bloom: 0.2,
  },
  light: {
    sunward: [
      [0, '#fff0e6'],
      [0.045, '#ffe0d2'],
      [0.11, '#f3d8d6'],
      [0.2, '#d8d9e8'],
      [0.32, '#bcd1ee'],
      [0.55, '#9dbfec'],
      [0.8, '#86aee6'],
    ],
    away: [
      [0, '#eceef4'],
      [0.06, '#dce5f3'],
      [0.16, '#c3d6f0'],
      [0.34, '#a9c7ed'],
      [0.55, '#96b8e9'],
      [0.8, '#83aae4'],
    ],
    horizon: 0.79,
    sun: 0.7217,
    glow: [1, 0.86, 0.8],
    bloom: 0.2,
  },
}
const PICTURES: Record<Look, [back: string, front: string, map: string]> = {
  dark: [darkBack, darkFront, darkMap],
  light: [lightBack, lightFront, lightMap],
}

/** Every step of `colours` over 0.8 of the picture's height, softened so that no stop shows as an edge. */
function ramp(colours: [number, string][]): number[] {
  const stops = colours.map(([at, hex]): [number, Triple] => [at, light(hex)])
  const at = (x: number, channel: 0 | 1 | 2) => {
    let i = 0
    while (i < stops.length - 2 && x > stops[i + 1]![0]) i++
    const [from, to] = [stops[i]!, stops[i + 1]!]
    const t = Math.max(0, Math.min(1, (x - from[0]) / (to[0] - from[0])))
    const eased = t * t * (1.5 - t) + t * 0.5
    return from[1][channel] + (to[1][channel] - from[1][channel]) * eased
  }
  return Array.from({ length: 256 }, (_, n) => {
    const x = (n / 255) * 0.8
    const reach = 0.006 + 0.3 * Math.min(0.12, x)
    const mean = (channel: 0 | 1 | 2) => {
      let sum = 0
      let weight = 0
      for (let j = -8; j <= 8; j++) {
        const w = 1 + Math.cos((j / 9) * Math.PI)
        sum += at(Math.abs(x + (j / 8) * reach), channel) * w
        weight += w
      }
      return sum / weight
    }
    return [mean(0), mean(1), mean(2), 1]
  }).flat()
}

const VERTEX = `#version 300 es
in vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D back,front,map,ramps;uniform vec2 size,focus;uniform float t,ratio,horizon,sun,day,bloom;uniform vec3 tint;out vec4 o;
float h(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
// a margin of 1.6 % all around, so nothing runs out when the layers move
vec2 cover(vec2 p){float a=size.x/size.y;vec2 s=a>ratio?vec2(1.,ratio/a):vec2(a/ratio,1.);return .016+.968*(focus*(1.-s)+p/size*s);}
vec3 enc(vec3 c){return mix(c*12.92,1.055*pow(max(c,1e-5),vec3(1./2.4))-.055,step(.0031308,c));}
vec3 air(vec2 u){float e=max(0.,horizon-u.y),d=u.x-sun;float x=(e/.8*255.+.5)/256.;vec3 c=mix(texture(ramps,vec2(x,.75)).rgb,texture(ramps,vec2(x,.25)).rgb,exp(-d*d*mix(7.,4.5,day)));
  if(day>.5)return enc(mix(c,.7+.3*(1.-exp((.7-c)/.3)),step(.7,c)));
  c*=1.5;float l=dot(c,vec3(.2126,.7152,.0722)),k=l/(1.+l*.7),q=smoothstep(.3,1.6,l)*.6;return enc(min(vec3(1.),mix(c*k/max(l,1e-5),k*vec3(1.12,.98,.9),q)));}
float wind(vec2 u,float t){return n(u*vec2(2.1,1.5)+vec2(-t*.022,t*.006))*.65+n(u*vec2(4.7,3.4)+vec2(-t*.034,-t*.01)+9.)*.35;}
vec2 bend(vec2 u,float t){return vec2(n(u*vec2(5.,11.)+t*.021),n(u*vec2(4.,9.)-t*.017+7.));}
void main(){
  vec2 p=vec2(gl_FragCoord.x,size.y-gl_FragCoord.y),u=cover(p);
  float s=sin(t*.0698),c=sin(t*.0449);                          // 90 and 140 seconds, there and back
  vec2 du=vec2(-.0040*s,.0010*c),dv=vec2(.0052*s,-.0022*c);      // the far sky one way, the near cloud the other
  float depth=texture(map,u+dv).b;
  vec2 near=dv*(.55+1.3*depth),ub=u+du,uf=u+near;
  ub+=.0022*(bend(ub,t)-bend(u,0.))*smoothstep(.62,.35,u.y);     // the ice cloud bends a little
  vec4 f=texture(front,uf),b=texture(back,ub),mf=texture(map,uf);
  // light finds its way through clouds out of sight: a slow wide field moves over the sunlit parts
  float m=clamp(1.+1.15*(wind(u,t)-wind(u,0.)),.5,1.3);
  float sb=mix(1.,m,.5*smoothstep(.5,.8,u.y));
  vec3 col=mix(mix(air(u),b.rgb*sb,b.a),f.rgb*mix(1.,m,mf.r),f.a);
  col=1.-(1.-col)*(1.-mf.a*tint*bloom*m);
  col+=(fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)/255.;
  o=vec4(col,1.);
}`

export async function clouds(look: Look): Promise<BuildPainter> {
  const [back, front, lit] = PICTURES[look]
  const pictures = await Promise.all([map(back), map(front), map(lit)])
  const sky = SKIES[look]
  return (gl) => {
    const program = pageProgram(gl, VERTEX, FRAGMENT)
    wholePage(gl, program)
    const at = (name: string) => gl.getUniformLocation(program, name)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    const wrap = gl.CLAMP_TO_EDGE
    for (const [unit, name] of ['back', 'front', 'map'].entries()) {
      texture(gl, program, unit, name, {
        wrap,
        smaller: gl.LINEAR_MIPMAP_LINEAR,
        larger: gl.LINEAR,
      })
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pictures[unit]!)
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    texture(gl, program, 3, 'ramps', { wrap, smaller: gl.LINEAR, larger: gl.LINEAR })
    const colours = Float32Array.from([...ramp(sky.sunward), ...ramp(sky.away)])
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 2, 0, gl.RGBA, gl.FLOAT, colours)
    gl.uniform1f(at('ratio'), pictures[0]!.naturalWidth / pictures[0]!.naturalHeight)
    gl.uniform1f(at('horizon'), sky.horizon)
    gl.uniform1f(at('sun'), sky.sun)
    gl.uniform1f(at('day'), look === 'light' ? 1 : 0)
    gl.uniform3f(at('tint'), ...sky.glow)
    gl.uniform1f(at('bloom'), sky.bloom)
    const places = { size: at('size'), focus: at('focus'), t: at('t') }
    return {
      most: 2.6e6,
      draw({ width, height, box, seconds }) {
        gl.uniform2f(places.size, width, height)
        gl.uniform2f(places.focus, ...SCENES.clouds.focus(box.width / box.height))
        gl.uniform1f(places.t, seconds)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
    }
  }
}
