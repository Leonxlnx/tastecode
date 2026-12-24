import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'dahlia.glsl',
  sliders: {
    bloom: { label: 'Bloom', min: 0, max: 1, step: 0.05, value: 0.6 },
    dots: { label: 'Dot size', min: 2, max: 8, step: 1, value: 4 },
    breath: { label: 'Movement', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#ff74ae', '#e24c9c', '#b2409a', '#80409a', '#5e4894', '#fff0f6']),
  light: bands(['#e83e86', '#cf2f7c', '#a83484', '#7c3f8e', '#5f4a90', '#3c0f28']),
}

export const DAHLIA: BuiltInSource = {
  source: {
    name: 'Dahlia',
    look: 'both',
    corners: 1.3,
    dark: {
      base: '#1c0f1a',
      text: '#f4e6ee',
      accent: '#ff9ec4',
      colors: {
        ...BANDS.dark,
        sidebar: '#130812',
        selected: '#46203a',
        bubble: '#4f2340',
        tray: '#271524',
      },
      wallpaper: { ...WALLPAPER, still: '#1c0f1a', shade: 16 },
    },
    light: {
      base: '#fff8fb',
      text: '#2c1322',
      accent: '#b3195c',
      colors: {
        ...BANDS.light,
        sidebar: '#f9dbe7',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#f3bfd4',
        bubble: '#fbd3e2',
        tray: '#f9e6ee',
      },
      wallpaper: { ...WALLPAPER, still: '#fff8fb', shade: 34 },
    },
  },
  program: `// One dahlia, large and close, printed in four tones: rings of petals, each lying on the next.
vec3 paint(vec2 uv, vec2 px, float t) {
  float cell = floor(dots);
  vec2 at = floor(px / cell);
  vec2 p = (at + 0.5) * cell / size.y;
  vec2 q = p - vec2(size.x / size.y - 0.22, 0.36);
  float r = length(q);
  float turn = atan(q.y, q.x) + 0.05 * sin(t * breath * 0.06);
  float most = mix(0.66, 0.96, bloom);
  float slice = 3.14159 / 11.0;
  float level = 0.0;
  for (int i = 0; i < 7; i++) {
    float n = float(i);
    float reach = most * pow(1.0 - n / 7.4, 1.12) * (1.0 + 0.014 * breath * sin(t * 0.30 - n * 0.8));
    float u = r / reach;
    if (u > 1.0) continue;
    // Every ring stands in the gaps of the one before it.
    float a = turn + slice * mod(n, 2.0);
    float side = abs(a - (floor(a / (2.0 * slice)) + 0.5) * 2.0 * slice) / slice;
    // Round shoulders and a small point.
    float wide = pow(1.0 - pow(u, 4.5), 0.55);
    if (side > wide) continue;
    float v = side / max(wide, 0.001);
    // It comes out of the dark between the petals over it, and is brightest at its tip.
    level = 0.06 + 0.86 * smoothstep(0.40, 0.98, u) * (1.0 - 0.46 * v * v);
    level *= 0.80 + 0.20 * dot(q / max(r, 0.001), vec2(-0.45, 0.89));
  }
  // It rises out of the ground without an edge, and stays quiet where the bands end over it.
  level *= mix(0.42, 1.0, smoothstep(0.62, 0.92, uv.x)) * (1.0 - 0.94 * smoothstep(0.5, 1.0, r / most));
  float tone = dither(at, clamp(level, 0.0, 1.0), 3.0) * 3.0;
  vec3 low = dark ? vec3(0.27, 0.07, 0.19) : vec3(0.97, 0.80, 0.88);
  vec3 mid = dark ? vec3(0.55, 0.13, 0.35) : vec3(0.93, 0.56, 0.73);
  vec3 high = dark ? vec3(0.93, 0.42, 0.62) : vec3(0.82, 0.24, 0.50);
  return tone < 0.5 ? base : tone < 1.5 ? low : tone < 2.5 ? mid : high;
}
`,
}
