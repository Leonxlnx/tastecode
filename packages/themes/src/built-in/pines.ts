import type { BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'pines.glsl',
  sliders: {
    mist: { label: 'Mist', min: 0, max: 1, step: 0.05, value: 0.6 },
    wind: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.35 },
  },
}

export const PINES: BuiltInSource = {
  source: {
    name: 'Pines',
    look: 'both',
    corners: 1,
    dark: {
      base: '#0c1713',
      text: '#dde8df',
      accent: '#cfe08a',
      wallpaper: { ...WALLPAPER, still: '#0c1713', shade: 34 },
    },
    light: {
      base: '#f3f7f3',
      text: '#16221c',
      accent: '#2c6a4c',
      wallpaper: { ...WALLPAPER, still: '#f3f7f3', shade: 30 },
    },
  },
  program: `// Mist moving between the slopes of a forest, the far ones pale and the near ones dark.
float slope(float x, float n) {
  return noise(vec2(x * 1.1 + n * 17.3, n)) * 0.7 + noise(vec2(x * 3.1 + n * 5.7, n + 40.0)) * 0.3;
}

// 1 inside the wood of one slope, whose trees stand on its line.
float wood(vec2 p, float n, float foot, float rise, float wide, float tall) {
  float in_ = smoothstep(0.004, -0.004, p.y - foot - rise * slope(p.x, n) - tall * 0.25);
  float cell = floor(p.x / wide);
  for (int i = 0; i < 3; i++) {
    float c = cell + float(i) - 1.0;
    float r = hash(vec2(c, n + 7.0));
    float at = (c + 0.5 + 0.7 * (hash(vec2(c, n + 3.0)) - 0.5)) * wide;
    float top = foot + rise * slope(at, n) + tall * (0.55 + 0.6 * r);
    float below = (top - p.y) / tall;
    float bough = 0.62 + 0.38 * fract(below * (7.0 + 3.0 * r) + r);
    float half_ = wide * (0.02 + 0.62 * below) * bough;
    float edge = (half_ - abs(p.x - at)) / 0.0012;
    in_ = max(in_, clamp(edge, 0.0, 1.0) * step(0.0, below));
  }
  return in_;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = vec2(uv.x * size.x / size.y, uv.y);
  // By day the mist is the light part, and only the nearest trees stand dark in it.
  vec3 pale = dark ? vec3(0.50, 0.66, 0.57) : vec3(0.58, 0.72, 0.66);
  vec3 deep = dark ? base * 0.36 : mix(base, vec3(0.14, 0.27, 0.22), 0.66);
  vec3 far = mix(base, pale, dark ? 0.30 : 0.50);
  float up = smoothstep(0.25, 1.0, uv.y);
  vec3 colour = mix(mix(base, pale, dark ? 0.42 : 0.34), dark ? base * 0.80 : base, sqrt(up));
  for (int i = 0; i < 6; i++) {
    float n = float(i);
    float near = n / 5.0;
    float foot = mix(0.40, -0.06, pow(near, 0.8));
    float rise = mix(0.10, 0.17, near);
    float tall = mix(0.030, 0.26, near * near);
    float wide = mix(0.012, 0.085, near * near);
    vec3 tree = mix(far, deep, pow(near, dark ? 0.62 : 1.10));
    float w = wood(p, n, foot, rise, wide, tall);
    colour = mix(colour, tree, w);
    float line = foot + rise * slope(p.x, n);
    float drift = fbm(vec2(p.x * 1.4 - t * wind * (0.02 + 0.02 * n) + n * 9.0, p.y * 4.5 + n * 3.0));
    float low = smoothstep(line + 0.07, line - 0.10, p.y);
    float veil = low * smoothstep(0.30, 0.72, drift) * mist * mix(1.0, 0.55, near);
    colour = mix(colour, mix(base, pale, dark ? mix(0.46, 0.26, near) : mix(0.20, 0.30, near)), veil);
  }
  return colour + (hash(px) - 0.5) / 200.0;
}
`,
}
