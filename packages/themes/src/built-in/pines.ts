import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'trunks.glsl',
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
  program: `// Among the trunks on a foggy morning: every row further back is paler, and the light comes in
// between them from the right. Lengths are parts of the page's height, x from its right edge.
float row(vec2 p, float n, float many, float girth, float soft, float t) {
  float in_ = 0.0;
  float cell = floor(p.x * many);
  // Far back the crowns are seen, close by only trunks: theirs are above the page.
  float crowned = step(girth, 0.018);
  for (int i = 0; i < 3; i++) {
    float id = cell + float(i) - 1.0;
    if (hash(vec2(id, n + 9.0)) < 0.34) continue;
    float a = hash(vec2(id, n + 1.0));
    float b = hash(vec2(id, n + 5.0));
    // Each leans a little its own way, bends once, and grows thinner towards the top.
    float middle = (id + 0.16 + 0.68 * b) / many + (a - 0.5) * 0.080 * (p.y - 0.5) + 0.05 * girth * sin(p.y * (4.0 + 5.0 * b) + 40.0 * a);
    float side = p.x - middle;
    float half_ = girth * (0.34 + 0.66 * b * b) * (1.12 - 0.42 * p.y);
    half_ *= 1.0 + 0.10 * (noise(vec2(p.y * 70.0 + id, n)) - 0.5) + 0.5 * exp(-p.y * 9.0);
    in_ = max(in_, smoothstep(soft, -soft, abs(side) - half_));
    float from = (crowned > 0.5 ? 0.40 : 0.30) + 0.34 * a;
    float out_ = abs(side) - half_ * 0.8;
    if (p.y < from || out_ < 0.0 || out_ > 1.0 / many) continue;
    float gap = crowned > 0.5 ? 0.034 + 0.012 * a : 0.105;
    float hand = side > 0.0 ? 1.0 : 0.0;
    float tier = p.y / gap + 0.5 * hand + 7.0 * a;
    for (int k = 0; k < 2; k++) {
      vec2 name = vec2(floor(tier) + float(k), id * 3.0 + n + 50.0 * hand);
      float own = hash(name);
      if (own < (crowned > 0.5 ? 0.12 : 0.50)) continue;
      float other = hash(name + 17.0);
      float grown = smoothstep(from, from + 0.42, p.y);
      float long_ = crowned > 0.5 ? mix(0.012, 0.95 / many, grown * own) : 0.018 + 0.075 * other * other;
      float u = out_ / long_;
      if (u > 1.0) continue;
      float sway = wind * 0.005 * sin(t * (0.4 + 0.3 * own) + 6.0 * own + 2.0 * u) * u * crowned;
      float lies = (fract(tier) - float(k) - 0.35 + 0.5 * other) * gap - sway;
      // A living bough sinks under what it carries; a dead twig stands off as it broke.
      lies -= crowned > 0.5 ? long_ * (0.16 - (0.26 + 0.40 * other) * u) * u : long_ * (0.55 - 1.0 * own + 0.25 * u) * u;
      float thin = mix(0.0016, 0.0005, u);
      float hair = noise(vec2(out_ * 520.0 + 30.0 * own, lies * 90.0 + 9.0 * other)) * noise(vec2(out_ * 170.0, 40.0 * own));
      float hangs = crowned * min(long_ * 0.62, gap * 0.95) * (0.12 + 1.10 * hair) * sqrt(max(1.0 - u, 0.0)) * grown;
      in_ = max(in_, smoothstep(soft + 0.0012 * crowned, -soft, max(lies - thin - 0.18 * hangs, -lies - thin - hangs)));
    }
  }
  return in_;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = vec2((uv.x - 1.0) * size.x / size.y, uv.y);
  // Where the sun stands behind the trees.
  vec2 to = p - vec2(-0.44, 0.78);
  float far = length(to);
  float glow = exp(-far * far * 2.1);
  float heart = exp(-far * far * 11.0);
  vec3 air = dark ? mix(base * 0.95, vec3(0.27, 0.53, 0.42), 0.05 + 0.75 * glow) : mix(vec3(0.68, 0.86, 0.785), vec3(0.985, 1.0, 0.985), 0.28 + 0.72 * glow);
  air = mix(air, dark ? vec3(0.74, 0.86, 0.52) : vec3(1.0, 1.0, 0.94), heart * (dark ? 0.42 : 0.80));
  vec3 deep = dark ? base * vec3(0.22, 0.30, 0.30) : vec3(0.09, 0.28, 0.20);
  vec3 colour = air;
  // The words stand on the left: only what is far away in the fog comes that close to them.
  float room = smoothstep(0.32, 0.72, uv.x + 0.05 * sin(uv.y * 3.0));
  float stands = 0.0;
  for (int i = 0; i < 6; i++) {
    float n = float(i);
    float near = n / 5.0;
    float girth = 0.0060 + 0.050 * near * near;
    float many = mix(13.0, 1.9, pow(near, 0.62));
    float w = row(vec2(p.x + 3.7 * n, p.y), 20.0 * n + 3.0, many, girth, 0.0008 + 0.0042 * near * near * near, t);
    w *= i < 2 ? 0.40 + 0.60 * room : room;
    colour = mix(colour, mix(air, deep, mix(dark ? 0.24 : 0.12, dark ? 0.98 : 0.90, pow(near, 1.2))), w);
    stands = mix(stands, near, w);
    // Fog lies on the ground and drifts between one row and the next.
    float drift = fbm(vec2(p.x * 1.5 - t * wind * 0.016, p.y * 2.6) + 7.0 * n);
    float low = smoothstep(0.58, -0.05, p.y + 0.36 * (drift - 0.5));
    float veil = mist * (0.90 * low + 0.30 * smoothstep(0.45, 0.75, drift)) * mix(0.80, 0.40, near);
    colour = mix(colour, dark ? air * 1.12 + 0.012 : mix(air, vec3(0.94, 0.98, 0.955), 0.6), clamp(veil, 0.0, 1.0));
  }
  // Light through the gaps, in long slanting shafts; the closest trunks stand before it.
  float turn = atan(to.x, -to.y);
  float shaft = smoothstep(0.40, 0.80, noise(vec2(turn * 9.0 + 0.02 * t, 3.0))) * smoothstep(0.30, 0.75, noise(vec2(turn * 23.0 - 0.03 * t, 8.0)));
  shaft *= smoothstep(0.03, 0.30, far) * smoothstep(1.10, 0.20, far) * mix(0.4, 1.0, mist) * (1.0 - 0.8 * stands);
  colour = mix(colour, dark ? vec3(0.72, 0.88, 0.60) : vec3(1.0), shaft * (dark ? 0.24 : 0.50));
  // The open tab stands on the upper left corner: there the fog is the page's own colour.
  vec2 off = vec2(px.x / 480.0, (size.y - px.y) / 190.0);
  return mix(colour, base, exp(-dot(off, off)));
}
`,
}
