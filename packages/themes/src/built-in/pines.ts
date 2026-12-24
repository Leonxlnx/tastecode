import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'trunks.glsl',
  sliders: {
    mist: { label: 'Fog', min: 0, max: 1, step: 0.05, value: 0.5 },
    dots: { label: 'Dot size', min: 2, max: 8, step: 1, value: 4 },
    wind: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#9ad662', '#58bd6c', '#369f7c', '#33828a', '#3a6a94', '#f4ffd8']),
  light: bands(['#8fd65f', '#2c8a50', '#1f7a62', '#26707a', '#3a6488', '#12301e']),
}

export const PINES: BuiltInSource = {
  source: {
    name: 'Pines',
    look: 'both',
    corners: 1,
    dark: {
      base: '#0d1a14',
      text: '#dfeae1',
      accent: '#c8e07a',
      colors: {
        ...BANDS.dark,
        sidebar: '#07120d',
        selected: '#173424',
        bubble: '#26401f',
        tray: '#12221a',
      },
      wallpaper: { ...WALLPAPER, still: '#14271e', shade: 16 },
    },
    light: {
      base: '#f4faf5',
      text: '#14231b',
      accent: '#1f6b45',
      colors: {
        ...BANDS.light,
        sidebar: '#d5e8da',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#b9d9c3',
        bubble: '#cfe9d6',
        tray: '#e1efe4',
      },
      wallpaper: { ...WALLPAPER, still: '#ddf1e8', shade: 16 },
    },
  },
  program: `// Among trunks on a foggy morning, in a few flat tones: every row further back is paler, and the
// fog takes their feet dot by dot. Lengths are parts of the page's height, x from its right edge.
float row(vec2 p, float n, float many, float girth) {
  float in_ = 0.0;
  float cell = floor(p.x * many);
  for (int i = 0; i < 3; i++) {
    float id = cell + float(i) - 1.0;
    float a = hash(vec2(id, n + 1.0));
    float b = hash(vec2(id, n + 5.0));
    if (hash(vec2(id, n + 9.0)) < 0.30) continue;
    // Each leans a little its own way, and grows thinner towards the top.
    float middle = (id + 0.2 + 0.6 * b) / many + (a - 0.5) * 0.10 * (p.y - 0.5);
    float half_ = girth * (0.45 + 0.55 * b) * (1.15 - 0.40 * p.y + 0.6 * exp(-p.y * 9.0));
    in_ = max(in_, step(abs(p.x - middle), half_));
  }
  return in_;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float cell = floor(dots);
  vec2 at = floor(px / cell);
  vec2 s = (at + 0.5) * cell;
  vec2 p = vec2((s.x - size.x) / size.y, s.y / size.y);
  // Where the sun stands behind the trees, past the last of the bands: rings of light, each a little
  // paler than the next.
  float far = length((p - vec2(-0.13, 0.83)) * vec2(1.0, 1.15));
  vec3 night = dark ? mix(base, vec3(0.10, 0.22, 0.17), 0.55) : vec3(0.80, 0.91, 0.86);
  vec3 day = dark ? vec3(0.34, 0.56, 0.38) : vec3(0.985, 1.0, 0.97);
  vec3 heart = dark ? vec3(0.74, 0.88, 0.55) : vec3(1.0, 1.0, 0.90);
  float glow = dither(at, clamp(1.04 - far * 1.22, 0.0, 1.0), 4.0);
  vec3 air = mix(night, day, glow);
  air = mix(air, heart, dither(at, clamp(0.95 - far * 5.0, 0.0, 1.0), 2.0));
  vec3 deep = dark ? base * 0.62 : vec3(0.20, 0.40, 0.31);
  vec3 colour = air;
  // The words stand on the left: only what is far away in the fog comes that close to them.
  float room = smoothstep(0.34, 0.66, uv.x);
  for (int i = 0; i < 4; i++) {
    float n = float(i);
    float near = n / 3.0;
    float w = row(vec2(p.x + 2.3 * n, p.y), 20.0 * n + 3.0, mix(8.5, 1.7, pow(near, 0.7)), 0.008 + 0.040 * near * near);
    w *= n < 0.5 ? 1.0 : step(0.5, room + 0.4 * near * (room - 1.0));
    // Fog lies on the ground and drifts between one row and the next.
    float drift = noise(vec2(p.x * 2.0 - t * wind * 0.05 + 7.0 * n, p.y * 3.0 + n));
    float clear = clamp((p.y - mix(0.44, 0.10, near) * mist * 2.0 + 0.28 * (drift - 0.5)) * 3.2 + 0.30, 0.0, 1.0);
    vec3 tone = mix(air, deep, dark ? 0.26 + 0.62 * near : 0.12 + 0.52 * near);
    colour = mix(colour, tone, w * dither(at, clear, 2.0));
  }
  // The open tab stands on the upper left corner: there the fog is the page's own colour.
  vec2 off = vec2(px.x / 480.0, (size.y - px.y) / 190.0);
  return mix(colour, base, exp(-dot(off, off)));
}
`,
}
