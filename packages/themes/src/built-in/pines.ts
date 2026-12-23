import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'crowns.glsl',
  sliders: {
    mist: { label: 'Fog', min: 0, max: 1, step: 0.05, value: 0.5 },
    wind: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#9ad662', '#58bd6c', '#369f7c', '#33828a', '#3a6a94', '#f4ffd8']),
  light: bands(['#4f9a2e', '#2c8a50', '#1f7a62', '#26707a', '#3a6488', '#12301e']),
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
        selected: '#223619',
        bubble: '#26401f',
        tray: '#12221a',
      },
      wallpaper: { ...WALLPAPER, still: '#0d1a14', shade: 34 },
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
      wallpaper: { ...WALLPAPER, still: '#f4faf5', shade: 34 },
    },
  },
  program: `// Lying on the forest floor and looking up: the trees run together overhead and leave the sky open.
// 1 inside the crowns of one ring of trees; q is the point as seen from the opening's middle.
float crowns(vec2 q, float n, float many, float reach, float t) {
  float r = length(q);
  float turn = atan(q.y, q.x) / 6.2832 * many;
  float cell = floor(turn);
  float in_ = 0.0;
  for (int i = 0; i < 5; i++) {
    float c = cell + float(i) - 2.0;
    float id = mod(c, many);
    float a = hash(vec2(id, n + 1.0));
    float b = hash(vec2(id, n + 5.0));
    // Some stand far back, and some places stay empty.
    float out_ = r - reach * (0.74 + 0.80 * a * a) - 0.9 * step(0.88, hash(vec2(id, n + 9.0)));
    if (out_ <= 0.0) continue;
    float sway = wind * 0.06 * sin(t * (0.35 + 0.2 * b) + c * 2.1) * exp(-out_ * 1.4);
    float side = (turn - c - 0.5 - 0.8 * (b - 0.5) - sway) / many * 6.2832 * r;
    // Boughs in many tiers, longer the lower they sit; each droops a little and ends in needles.
    float tier = (pow(out_, 0.78) - 0.16 * abs(side)) * (30.0 + 16.0 * b) + (side > 0.0 ? 0.45 : 0.0);
    float own = hash(vec2(floor(tier), id + (side > 0.0 ? 31.0 : 0.0)));
    float wide = (0.0035 + (0.090 + 0.075 * a) * pow(out_, 0.92)) * mix(0.50, 1.0, fract(tier)) * (0.74 + 0.40 * own);
    wide += (0.0015 + 0.022 * out_) * (noise(vec2(out_ * 210.0, side * 60.0 + id)) - 0.5);
    in_ = max(in_, smoothstep(0.0012 + 0.004 * out_, -0.0012, abs(side) - wide));
  }
  return in_;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float wide = size.x / size.y;
  vec2 q = (uv - vec2(0.44, 0.53)) * vec2(wide * 0.68, 1.0);
  float r = length(q);
  // The sky is brightest where nothing stands in it, a little up and to the right of the middle.
  vec2 gap = q - vec2(0.14, 0.12);
  float open = exp(-dot(gap, gap) * 3.4);
  vec3 sky = dark ? mix(base, vec3(0.36, 0.60, 0.48), 0.10 + 0.40 * open) : mix(vec3(0.76, 0.90, 0.83), base, 0.25 + 0.75 * open);
  vec3 deep = dark ? base * vec3(0.24, 0.30, 0.30) : vec3(0.15, 0.35, 0.25);
  vec3 colour = sky;
  if (dark) {
    vec2 star = floor(px / 2.0);
    float lit = step(0.99955, hash(star)) * (0.55 + 0.45 * sin(t * 0.7 + 40.0 * hash(star + 9.0)));
    colour += vec3(0.60, 0.70, 0.62) * lit;
  }
  for (int i = 0; i < 5; i++) {
    float n = float(i);
    float near = n / 4.0;
    float w = crowns(q, 20.0 * n + 3.0, 74.0 - 11.0 * n, 0.40 + 0.075 * n, t);
    vec3 tree = mix(sky, deep, mix(dark ? 0.40 : 0.16, dark ? 1.0 : 0.84, pow(near, 1.5)));
    colour = mix(colour, tree, w);
    float drift = fbm(q * (1.7 + 0.3 * n) + vec2(t * wind * 0.018 + 5.0 * n, 0.0));
    float veil = mist * smoothstep(0.36, 0.70, drift) * smoothstep(1.15, 0.35, r) * mix(0.60, 0.16, near);
    colour = mix(colour, sky, veil);
  }
  return mix(colour, deep, (dark ? 0.62 : 0.16) * smoothstep(0.62, 1.20, r));
}
`,
}
