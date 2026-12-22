import type { BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'signs.glsl',
  sliders: {
    grid: { label: 'Size', min: 14, max: 36, step: 1, value: 22 },
    swell: { label: 'Swell', min: 0, max: 1, step: 0.05, value: 0.4 },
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
  'code-comment': '#9c9c9c',
  'terminal-bright-black': '#969696',
  outline: '#989898',
  'prompt-edge': '#989898',
  edge: '#8a8a8a',
  line: '#5c5c5c',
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
  warning: '#5b3b00',
  added: '#004d21',
  removed: '#8a0101',
  'text-off': '#484848',
  'code-keyword': '#315196',
  'code-string': '#005f4e',
  'code-number': '#2c5296',
  'code-type': '#005b6f',
  'code-attribute': '#534894',
  'code-escape': '#7d3a74',
  'code-comment': '#535353',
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
      colors: DARK,
      wallpaper: { ...WALLPAPER, still: '#000000', shade: 0 },
    },
    light: {
      base: '#ffffff',
      text: '#000000',
      accent: '#0033c7',
      colors: LIGHT,
      wallpaper: { ...WALLPAPER, still: '#ffffff', shade: 0 },
    },
  },
  program: `// A sea written in signs: a dot, a dash, a slash, a cross, and a full stop where a wave breaks.
float bar(vec2 q, vec2 half_) {
  vec2 d = abs(q) - half_;
  return max(d.x, d.y);
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 cell = floor(px / grid);
  vec2 q = px - (cell + 0.5) * grid;
  vec2 c = (cell + 0.5) * grid / size.y;
  float clock = t * swell;
  float wave = 0.20 + 0.055 * sin(c.x * 3.1 + clock * 0.8) + 0.035 * sin(c.x * 6.7 - clock * 1.1) + 0.02 * sin(c.x * 13.0 + clock * 1.9);
  float deep = wave - c.y;
  float ripple = noise(vec2(c.x * 5.0 - clock * 0.5, c.y * 9.0 + clock * 0.35));
  float level = deep < 0.0 ? -1.0 : clamp(1.0 - deep / 0.20, 0.0, 1.0) * 0.72 + ripple * 0.42;
  float big = grid * 0.26;
  float thin = max(grid * 0.045, 0.8);
  float d = 99.0;
  bool crest = deep >= 0.0 && deep < grid / size.y;
  if (crest) d = length(q) - big * 0.72;
  else if (level > 0.78) d = min(bar(q, vec2(big, thin)), bar(q, vec2(thin, big)));
  else if (level > 0.58) d = bar(vec2(q.x * 0.7071 + q.y * 0.7071, q.y * 0.7071 - q.x * 0.7071), vec2(big, thin));
  else if (level > 0.38) d = bar(q, vec2(big, thin));
  else if (level > 0.0) d = length(q) - thin * 1.3;
  float ink = clamp(0.5 - d, 0.0, 1.0);
  return mix(base, crest ? accent : text, ink);
}
`,
}
