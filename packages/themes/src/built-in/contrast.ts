import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'line.glsl',
  leads: false,
  sliders: {
    weight: { label: 'Line width', min: 1, max: 12, step: 1, value: 4 },
    bend: { label: 'Bend', min: 0, max: 400, step: 10, value: 220 },
  },
}

/** Every word at 7 to 1 on every surface, under the pointer too (built-in.test.ts). */
const DARK = {
  sidebar: '#000000',
  card: '#0c0c0c',
  prompt: '#0c0c0c',
  tray: '#050505',
  menu: '#121212',
  'menu-tray': '#0a0a0a',
  selected: '#1c1c1c',
  code: '#0c0c0c',
  well: '#080808',
  hover: '#ffffff17',
  'text-soft': '#dadada',
  'text-faint': '#c4c4c4',
  error: '#ffa79c',
  warning: '#efb34b',
  added: '#69d390',
  removed: '#ffa79d',
  'text-off': '#b0b0b0',
  'code-punctuation': '#9c9c9c',
  'code-comment': '#b8b8b8',
  'terminal-bright-black': '#969696',
  outline: '#989898',
  'prompt-edge': '#989898',
  edge: '#8a8a8a',
  line: '#5c5c5c',
  frame: '#8a8a8a',
}

const LIGHT = {
  sidebar: '#ffffff',
  card: '#ffffff',
  prompt: '#ffffff',
  tray: '#f4f4f4',
  menu: '#ffffff',
  'menu-tray': '#f4f4f4',
  selected: '#e8e8e8',
  code: '#f6f6f6',
  well: '#f6f6f6',
  hover: '#00000012',
  'text-soft': '#2b2b2b',
  'text-faint': '#3d3d3d',
  error: '#890000',
  warning: '#543600',
  added: '#00451d',
  removed: '#7d0000',
  'added-fill': '#b3e5c5',
  'removed-fill': '#facfca',
  'text-off': '#484848',
  'code-keyword': '#1a3890',
  'code-string': '#6b2b00',
  'code-number': '#005042',
  'code-type': '#6a1d78',
  'code-attribute': '#473b86',
  'code-escape': '#6f2d67',
  'code-comment': '#464646',
  'terminal-red': '#a62920',
  'terminal-green': '#00662e',
  'terminal-yellow': '#775100',
  'terminal-blue': '#1f54b3',
  'terminal-magenta': '#7b38a8',
  'terminal-cyan': '#006268',
  'terminal-white': '#585858',
  'terminal-bright-red': '#a9251d',
  'terminal-bright-green': '#006631',
  'terminal-bright-yellow': '#765100',
  'terminal-bright-blue': '#1e54b2',
  'terminal-bright-magenta': '#7b39a6',
  'terminal-bright-cyan': '#00626a',
  'terminal-bright-white': '#585858',
  outline: '#5d5d5d',
  'prompt-edge': '#5d5d5d',
  edge: '#6a6a6a',
  line: '#949494',
  frame: '#6a6a6a',
}

const BANDS = {
  dark: bands(['#ffd60a', '#e8e8e8', '#bdbdbd', '#969696', '#747474', '#ffffff']),
  light: bands(['#0033c7', '#3a3a3a', '#565656', '#707070', '#8a8a8a', '#000000']),
}

export const CONTRAST: BuiltInSource = {
  source: {
    name: 'High contrast',
    look: 'both',
    corners: 0.6,
    dark: {
      base: '#000000',
      text: '#ffffff',
      accent: '#ffd60a',
      colors: { ...BANDS.dark, ...DARK },
      wallpaper: { ...WALLPAPER, still: '#000000', shade: 0 },
    },
    light: {
      base: '#ffffff',
      text: '#000000',
      accent: '#0033c7',
      colors: { ...BANDS.light, ...LIGHT },
      wallpaper: { ...WALLPAPER, still: '#ffffff', shade: 0 },
    },
  },
  program: `// Nothing but one line: it comes in below, turns once and leaves at the top.
vec3 paint(vec2 uv, vec2 px, float t) {
  float gap = 56.0;
  float round_ = min(bend, min(size.x, size.y) * 0.6);
  // The corner it turns round, and the line as a distance from it, on whole pixels.
  vec2 heart = vec2(floor(size.x - gap - round_), floor(gap + round_));
  vec2 q = vec2(px.x - heart.x, heart.y - px.y);
  float off = q.x > 0.0 && q.y > 0.0 ? length(q) - round_ : max(q.x, q.y) - round_;
  return mix(base, accent, clamp(floor(weight) * 0.5 + 0.5 - abs(off), 0.0, 1.0));
}
`,
}
