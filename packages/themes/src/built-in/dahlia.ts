import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'dahlia.glsl',
  sliders: {
    bloom: { label: 'Bloom', min: 0, max: 1, step: 0.05, value: 0.6 },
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
  program: `// One dahlia, large and close, coming out of the dark: rings of petals, each lying on the next.
vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = px / size.y;
  float right = size.x / size.y;
  vec2 q = p - vec2(right - 0.24, 0.30);
  float r = length(q);
  float turn = atan(q.y, q.x) + 0.10 * sin(t * breath * 0.05);
  vec3 deep = dark ? vec3(0.20, 0.03, 0.13) : vec3(0.70, 0.13, 0.38);
  vec3 body = dark ? vec3(0.72, 0.12, 0.40) : vec3(0.95, 0.46, 0.66);
  vec3 tip = dark ? vec3(1.0, 0.72, 0.80) : vec3(1.0, 0.86, 0.91);
  vec2 sun = normalize(vec2(-0.45, 0.90));
  float many = 17.0;
  float slice = 3.14159 / many;
  float most = mix(0.62, 0.86, bloom);
  // What a shadow takes away: by day it stays pink, never grey.
  vec3 dim = dark ? vec3(0.62) : vec3(0.13, 0.34, 0.24);
  vec3 colour = base;
  float flower = 0.0;
  for (int i = 0; i < 15; i++) {
    float n = float(i);
    float in_ = n / 14.0;
    float open = 1.0 + 0.020 * breath * sin(t * 0.35 - n * 0.55);
    float reach = most * pow(1.0 - in_ * 0.955, 1.25) * open;
    // Every ring stands in the gaps of the one before it.
    float a = turn + slice * mod(n, 2.0) + 0.025 * sin(n * 1.7);
    float id = floor(a / (2.0 * slice));
    float side = a - (id + 0.5) * 2.0 * slice;
    float own = hash(vec2(mod(id, many), n));
    float long_ = reach * (0.965 + 0.07 * own);
    float u = r / long_;
    if (u > 1.25) continue;
    // Round shoulders and a small point: how wide the petal is, as a part of its slice.
    float shape = 1.03 * pow(clamp(1.0 - pow(clamp(u, 0.0, 1.0), 5.5), 0.0, 1.0), 0.62);
    float v = clamp(side / (slice * max(shape, 0.001)), -1.0, 1.0);
    float edge = (abs(side) - slice * shape) * r;
    vec2 out_ = vec2(edge, r - long_);
    float past = length(max(out_, 0.0)) + min(max(out_.x, out_.y), 0.0);
    float soft = 0.0011;
    // The petals under it are in its shadow, which is shorter under a short one; the page is not.
    colour *= 1.0 - dim * flower * smoothstep(min(0.045, 0.24 * long_), 0.0, past);
    float inside = smoothstep(soft, -soft, past);
    if (inside <= 0.0) continue;
    flower = max(flower, inside);
    vec2 way = q / max(r, 0.001);
    float lit = 0.62 + 0.38 * dot(way, sun);
    float cup = 1.0 - 0.34 * v * v - 0.16 * smoothstep(0.10, 0.0, abs(v)) + 0.20 * v * dot(vec2(-way.y, way.x), sun);
    float rise = smoothstep(0.30, 1.0, u);
    vec3 petal = mix(deep, body, smoothstep(0.42, 0.88, u));
    petal = mix(petal, tip, rise * rise * rise * (dark ? 0.62 : 0.86) + 0.10 * own * rise);
    petal *= 1.0 - (dark ? vec3(1.0) : dim * 1.5) * (1.0 - cup * mix(0.55, 1.12, lit));
    petal *= 0.96 + 0.06 * noise(vec2(v * 9.0, u * 3.0 + n));
    colour = mix(colour, petal, inside);
  }
  // It leaves the dark slowly: the petals furthest out and away from the light stay in it.
  float away = smoothstep(0.30, 1.0, r / most) * (dark ? 0.86 : 0.70);
  away = max(away, (dark ? 0.55 : 0.30) * smoothstep(0.35, -0.55, dot(q, sun) / most));
  return mix(colour, base, clamp(away, 0.0, 1.0));
}
`,
}
