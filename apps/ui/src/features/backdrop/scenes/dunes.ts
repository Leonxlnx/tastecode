import type { Look } from '../../../theme'
import blueNoise from '../../../assets/backdrop/dunes-noise.png'
import lightMap from '../../../assets/backdrop/dunes-map.webp'
import { pageProgram, type BuildPainter } from '../live'
import { SCENES } from '../scenes'
import { between, fromLab, light, map, texture, toLab, wholePage, type Triple } from './paint'

/**
 * Dunes, alive: the last light on the sand, drawn as cells. One small map (three grey tiles: sunlight,
 * other light, warmth) is lit and coloured here once per cell and never per pixel, so every cell
 * covers whole device pixels at any screen scale. The light is what the cells draw: in the shade the
 * colours run smoothly and the cells come out as it gets brighter. A small window has as many cells
 * across the picture as a large one. At 0 seconds nothing has moved yet: it is the still picture.
 * After that thin cloud shadows and gusts of wind pass over the sand and the sky drifts.
 */

const COLOURS = {
  dark: {
    cool: '0:#05070f .10:#091024 .22:#0f1b42 .36:#182b66 .52:#2a4391 .68:#4c66bd .84:#8a9fe2 1:#d5ddfa',
    warm: '0:#05070f .10:#0a1024 .20:#171b43 .29:#342659 .38:#633259 .47:#954a57 .56:#c06559 .66:#e28a66 .77:#f3af85 .87:#f9cfad .95:#fde7d5 1:#fff7ee',
    hush: 0,
  },
  light: {
    cool: '0:#93a5d1 .05:#a3b3da .11:#b4c2e2 .20:#c5d0ea .34:#d6def1 .60:#e8edf8 1:#fafbfe',
    warm: '0:#93a5d1 .07:#a9b3da .15:#c0bcdc .25:#dbbed0 .36:#efc2bd .50:#f8cbb0 .66:#fbd8ba .82:#fde8cf 1:#fffaf0',
    hush: 0.09,
  },
}
const TONES = 13
/** Where the sentence stands, in CSS pixels: its width and height, and how far its middle is above the middle of the card. */
const SENTENCE = { width: 606, height: 64, above: 95.5 }
const MAP = { width: 1280, height: 1200 }
/** Cells across the whole picture, as near as whole device pixels allow. */
const ACROSS = 960
const cover = (box: { width: number; height: number }) =>
  Math.max(box.width / MAP.width, box.height / MAP.height)

/** Which part of the map a page shows: `object-fit: cover` with this `object-position`. */
function placement(width: number, height: number) {
  const [x, y] = SCENES.dunes.focus(width / height)
  return { x, y }
}

/** Colour stops cut into tones in OKLab, so that the steps look equally far apart. */
function ramp(stops: string): number[] {
  const list = stops.split(' ').map((stop): [number, Triple] => {
    const [at, hex] = stop.split(':')
    return [Number(at), toLab(light(hex!))]
  })
  const byte = (v: number) => {
    const c = Math.min(1, Math.max(0, v))
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)) / 255
  }
  return Array.from({ length: TONES }, (_, i) => {
    const t = i / (TONES - 1)
    const n = Math.max(
      1,
      list.findIndex(([at]) => at >= t - 1e-6),
    )
    const [from, to] = [list[n - 1]!, list[n]!]
    const k = Math.min(1, Math.max(0, (t - from[0]) / (to[0] - from[0])))
    return fromLab(between(from[1], to[1], k)).map(byte)
  }).flat()
}

const VERTEX = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`
const FRAGMENT = `precision highp float;
uniform sampler2D map,blue;
uniform vec2 grid;       // cells in the canvas
uniform vec4 crop;       // the part of the map: origin, size
uniform vec4 rest;       // the place of the sentence: centre, half size (in cells). The light keeps off it
uniform vec4 drift;      // cloud shadows x z, gusts, sky
uniform float hush;      // how light the place of the sentence is
uniform vec2 change;     // share of the cells that show the new colours, share that show at all
uniform vec3 from[${TONES * 2}],to[${TONES * 2}];
float tile(vec2 uv,float n){vec2 e=.5/vec2(${MAP.width}.,${MAP.height}.);uv=clamp(uv,e,1.-e);float v=texture2D(map,vec2(uv.x,(uv.y+n)/3.)).r;return v*v;}
float hash(vec2 p){p=mod(p,256.);vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=p-i;f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
float cloud(vec2 p,vec2 o){return noise(p+o)*.7+noise(p*2.7+o*2.+5.)*.3;}
void main(){
  vec2 cell=floor(vec2(gl_FragCoord.x,grid.y-gl_FragCoord.y));
  vec2 uv=crop.xy+(cell+.5)/grid*crop.zw;
  float sun=tile(uv,0.),glow=tile(uv,1.),warm=tile(uv,2.);
  float under=(uv.y-.11787)*1.4423;
  if(under>.012){                                  // a place on the ground, in metres
    float z=165./under;vec2 g=vec2((uv.x-.5)*z*.9326,z);
    vec2 a=g/vec2(190.,240.);
    float shade=cloud(a,drift.xy)-cloud(a,vec2(0.));
    vec2 b=vec2(g.x*.86+g.y*.5,g.y*.86-g.x*.5)/vec2(46.,15.);
    float gust=(noise(b+vec2(drift.z,0.))-noise(b))*smoothstep(.12,.3,under);
    sun*=clamp(1.+1.55*shade+.34*gust,.22,1.2);
    glow*=1.+.30*shade+.16*gust;
  }else{
    float q=1./(max(-under,0.)*5.9+.2);
    vec2 s=vec2((uv.x-.5)*q*1.3,q*5.);
    glow*=1.+.55*(noise(s+vec2(drift.w,0.))-noise(s))*smoothstep(0.,.02,-under);
  }
  vec2 r=(cell+.5-rest.xy)/rest.zw;r*=r;float calm=exp(-(r.x*r.x*r.x+r.y*r.y));
  sun*=1.-.9*calm;glow+=(hush-glow)*.45*calm;warm*=1.-.5*calm;
  vec3 n=(floor(texture2D(blue,(mod(cell,64.)+.5)/64.).rgb*255.+.5)+.5)/256.;
  if(n.z>change.y){gl_FragColor=vec4(0.);return;}
  float light=glow+sun*(1.-glow);
  float hue=warm+(1.-warm)*smoothstep(.05,.30,sun);
  float tone=clamp(light,0.,1.)*${TONES - 1}.,part=fract(tone);
  tone=min(floor(tone)+mix(part,step(1.,part+n.x),smoothstep(.10,.30,light)*(1.-calm)),${TONES - 1}.); // smooth in the shade, cells in the light
  bool fresh=n.z<change.x;vec3 c=vec3(0.);
  for(int i=0;i<${TONES};i++)c+=max(0.,1.-abs(tone-float(i)))*(fresh?mix(to[i],to[i+${TONES}],hue):mix(from[i],from[i+${TONES}],hue));
  gl_FragColor=vec4(c+(n.y-.5)/255.,1.);
}`

export async function dunes(look: Look): Promise<BuildPainter> {
  const [lit, blue] = await Promise.all([map(lightMap), map(blueNoise)])
  return (gl) => {
    const program = pageProgram(gl, VERTEX, FRAGMENT)
    wholePage(gl, program)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    for (const [unit, name, picture] of [
      [0, 'map', lit],
      [1, 'blue', blue],
    ] as const) {
      const filter = unit ? gl.NEAREST : gl.LINEAR
      texture(gl, program, unit, name, { wrap: gl.CLAMP_TO_EDGE, smaller: filter, larger: filter })
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, picture)
    }
    const at = (name: string) => gl.getUniformLocation(program, name)
    const colours = new Float32Array([...ramp(COLOURS[look].cool), ...ramp(COLOURS[look].warm)])
    gl.uniform3fv(at('from[0]'), colours)
    gl.uniform3fv(at('to[0]'), colours)
    gl.uniform2f(at('change'), 1.01, 1.01)
    const places = {
      grid: at('grid'),
      crop: at('crop'),
      rest: at('rest'),
      hush: at('hush'),
      drift: at('drift'),
    }
    gl.uniform1f(places.hush, COLOURS[look].hush)
    return {
      fps: 20,
      cell: (box) => (MAP.width * cover(box)) / ACROSS,
      draw({ width: cols, height: rows, box, px, seconds }) {
        const where = placement(box.width, box.height)
        const scale = cover(box)
        const w = box.width / scale / MAP.width
        const h = box.height / scale / MAP.height
        gl.uniform2f(places.grid, cols, rows)
        gl.uniform4f(
          places.crop,
          (1 - w) * where.x,
          (1 - h) * where.y,
          (w * cols) / px / box.width,
          (h * rows) / px / box.height,
        )
        const css = px
        gl.uniform4f(
          places.rest,
          (box.width / 2) * css,
          (box.height / 2 - SENTENCE.above) * css,
          (Math.min(SENTENCE.width, 0.84 * box.width) / 2 + 70) * css,
          (SENTENCE.height / 2 + 30) * css,
        )
        gl.uniform4f(
          places.drift,
          (seconds * 0.0125) % 256,
          (seconds * 0.004) % 256,
          (seconds * -0.11) % 256,
          (seconds * 0.006) % 256,
        )
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
    }
  }
}
