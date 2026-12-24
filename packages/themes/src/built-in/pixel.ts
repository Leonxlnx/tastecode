import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'cloud.glsl',
  sliders: {
    dots: { label: 'Dot size', min: 2, max: 8, step: 1, value: 6 },
    wind: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#ff9560', '#ff6c84', '#cf5cb4', '#8c5fd2', '#5a60dc', '#fff3d6']),
  light: bands(['#ff9c63', '#f0628a', '#b05acc', '#6a5ae0', '#3f62d8', '#1b1c46']),
}

export const PIXEL: BuiltInSource = {
  source: {
    name: 'Pixel',
    look: 'both',
    corners: 0,
    // The bands' cells are the cloud's dots: the page is drawn with one size of square.
    grain: 1.5,
    dark: {
      base: '#131230',
      text: '#f1ebdd',
      accent: '#ffc46b',
      colors: {
        ...BANDS.dark,
        sidebar: '#0b0a20',
        selected: '#2b2960',
        bubble: '#322f70',
        tray: '#1a1840',
      },
      wallpaper: { ...WALLPAPER, still: '#131230', shade: 0 },
    },
    light: {
      base: '#eaf0ff',
      text: '#1b1c46',
      accent: '#3f45c9',
      colors: {
        ...BANDS.light,
        sidebar: '#ccd8fb',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#adbff4',
        bubble: '#ffd0c5',
        tray: '#d9e2fd',
      },
      wallpaper: { ...WALLPAPER, still: '#eaf0ff', shade: 0 },
    },
  },
  program: `// One tall cloud with the last sun on it, in four colours and nothing between them but dots.
// Round heads packed side by side, each a little ball: 1 on top of one, 0 where two meet.
float heads(vec2 p) {
  vec2 cell = floor(p);
  float near = 9.0;
  for (int i = 0; i < 9; i++) {
    vec2 c = cell + vec2(float(i % 3) - 1.0, float(i / 3) - 1.0);
    vec2 q = c + 0.5 + 0.8 * (vec2(hash(c), hash(c + 57.0)) - 0.5) - p;
    near = min(near, dot(q, q));
  }
  return 1.0 - min(near * 1.35, 1.0);
}

// How thick the cloud is at a point; none below 0.
float mass(vec2 p, float right, float t) {
  float drift = t * wind * 0.010;
  float y = p.y;
  // It stands at the page's right edge, clear of where the bands come apart: broad at the foot, a
  // waist where the words' box ends, and a crown that leans with the wind.
  float half_ = mix(0.56, 0.225, smoothstep(-0.05, 0.40, y)) + 0.07 * smoothstep(0.56, 0.80, y);
  float middle = right - 0.06 - 0.03 * smoothstep(0.55, 0.95, y) + 0.03 * sin(y * 9.0 + 1.0);
  // It goes on past the page's edge: only the side towards the words has an outline.
  float body = 1.0 - max(middle - p.x, (p.x - middle) * 0.4) / half_;
  body = min(body, (0.945 - y) / 0.20);
  vec2 q = p + 0.03 * vec2(noise(p * 6.0), noise(p * 6.0 + 9.0)) - vec2(drift * 0.4, drift);
  float puffs = 0.62 * heads(q * 5.2) + 0.30 * heads(q * 11.0 + 4.0) + 0.14 * heads(q * 23.0);
  return min(body, 0.85) + puffs * 0.62 - 0.52;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float cell = floor(dots);
  vec2 at = floor(px / cell);
  vec2 p = (at + 0.5) * cell / size.y;
  float right = size.x / size.y;
  vec3 low = dark ? vec3(0.27, 0.27, 0.60) : vec3(0.60, 0.68, 0.95);
  vec3 mid = dark ? vec3(0.80, 0.45, 0.45) : vec3(1.0, 0.74, 0.70);
  vec3 high = dark ? vec3(0.97, 0.85, 0.69) : vec3(1.0, 1.0, 1.0);

  // The sky: a few dots low down, and hardly any where the words are.
  float glow = clamp(0.40 - p.y * 0.72, 0.0, 1.0) * smoothstep(0.05, 0.85, uv.x);
  vec3 colour = mix(base, low, dither(at, glow * glow * 1.7, 1.0) * (dark ? 0.75 : 0.55));
  float star = step(0.9991, hash(at)) * step(0.42, p.y);
  if (dark && star > 0.0) colour = mix(base, high, 0.35 + 0.35 * sin(t * 0.6 + 50.0 * hash(at + 3.0)));

  float here = mass(p, right, t);
  if (here > 0.0) {
    // Lit where it grows thinner towards the sun, up on the left; the far side and the foot sink.
    vec2 sun = vec2(-0.76, 0.65);
    float light = 0.34 + 1.05 * (here - mass(p + sun * 0.030, right, t)) + 0.62 * (here - mass(p + sun * 0.085, right, t));
    light += 0.16 * smoothstep(0.10, 0.90, p.y) - 0.26 * smoothstep(right - 0.26, right + 0.05, p.x);
    light *= mix(0.45, 1.0, smoothstep(-0.02, 0.36, p.y));
    float level = dither(at, clamp(light, 0.0, 1.0), 3.0) * 3.0;
    colour = level < 0.5 ? mix(base, low, dark ? 0.50 : 0.74) : level < 1.5 ? low : level < 2.5 ? mid : high;
  }
  return colour;
}
`,
}
