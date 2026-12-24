import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'signal.glsl',
  leads: false,
  sliders: {
    lines: { label: 'Number of lines', min: 8, max: 30, step: 1, value: 18 },
    speed: { label: 'Movement', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#ff6026', '#e23f22', '#b8322e', '#8c3032', '#623034', '#fff1e2']),
  light: bands(['#f2601c', '#dd4a1e', '#b84430', '#8f4a44', '#6b5254', '#3a1608']),
}

export const SIGNAL: BuiltInSource = {
  source: {
    name: 'Signal',
    look: 'both',
    corners: 0.6,
    grain: 0.75,
    dark: {
      base: '#0d0c0c',
      text: '#ededed',
      accent: '#ff6a2b',
      colors: {
        ...BANDS.dark,
        sidebar: '#170f0b',
        selected: '#2f1c12',
        bubble: '#33190d',
        tray: '#17120f',
      },
      wallpaper: { ...WALLPAPER, still: '#0d0c0c', shade: 45 },
    },
    light: {
      base: '#f3f4f5',
      text: '#17181a',
      accent: '#cf4308',
      colors: {
        ...BANDS.light,
        sidebar: '#e2e4e7',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#cdd1d8',
        bubble: '#fbdfd0',
        tray: '#e6e7ea',
      },
      wallpaper: { ...WALLPAPER, still: '#f3f4f5', shade: 45 },
    },
  },
  program: `// A landscape seen from straight above, in lines of equal height. One of them climbs: the signal.
float land(vec2 p, float t) {
  float slow = t * speed * 0.03;
  p += 0.10 * vec2(noise(p * 2.3 + slow), noise(p * 2.3 + 40.0 - slow)) - 0.05;
  float right = size.x / size.y;
  float sum = 0.0;
  for (int i = 0; i < 6; i++) {
    float n = float(i);
    vec2 at = vec2(right - 0.06 - 0.78 * hash(vec2(n, 3.0)) * hash(vec2(n, 8.0)), hash(vec2(n, 5.0)));
    at += 0.03 * vec2(sin(slow * 5.0 + n * 2.0), cos(slow * 4.0 + n));
    if (i == 0) at = vec2(right - 0.30, 0.74);
    if (i == 1) at = vec2(right - 0.13, 0.20);
    vec2 q = (p - at) * mat2(0.90, 0.42, -0.42, 0.90) * vec2(1.0, 1.45);
    float wide = i == 0 ? 0.30 : 0.17 + 0.16 * hash(vec2(n, 7.0));
    sum += (i == 0 ? 1.0 : 0.42 + 0.3 * hash(vec2(n, 9.0))) * exp(-dot(q, q) / (wide * wide));
  }
  return sum + 0.10 * noise(p * 3.1 + 7.0);
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = px / size.y;
  float step_ = 1.0 / size.y;
  float here = land(p, t);
  vec2 slope = vec2(land(p + vec2(step_, 0.0), t), land(p + vec2(0.0, step_), t)) - here;
  float steep = max(length(slope), 0.00002);
  // The flat land on the left carries the words: the lines are gone before they reach them.
  float room = smoothstep(0.10, 0.62, uv.x + 0.10 * (uv.y - 0.5));

  float level = here * lines;
  float off = abs(fract(level + 0.5) - 0.5) / (steep * lines);
  float fifth = 1.0 - step(0.5, mod(floor(level + 0.5), 5.0));
  float ink = 1.0 - smoothstep(mix(0.20, 0.45, fifth), mix(1.05, 1.35, fifth), off);
  // Where the land is nearly flat a line would swell to a stain.
  ink *= smoothstep(0.0, 0.16 / size.y, steep);
  vec3 colour = mix(base, text, ink * room * mix(dark ? 0.17 : 0.20, dark ? 0.34 : 0.40, fifth));

  for (int i = 0; i < 2; i++) {
    // As one fades out at the top the next comes in at the foot.
    float way = fract(t * speed * 0.012 + 0.22 + 0.5 * float(i)) * 1.8;
    float far = abs(here - mix(0.20, 1.02, way)) / steep;
    float one = (1.0 - smoothstep(0.8, 1.8, far)) * smoothstep(0.0, 0.10, way) * smoothstep(1.0, 0.86, way);
    colour = mix(colour, accent, one * smoothstep(0.24, 0.62, uv.x));
  }
  return colour;
}
`,
}
