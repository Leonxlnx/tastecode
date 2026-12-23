import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'window.glsl',
  leads: false,
  sliders: {
    slats: { label: 'Number of slats', min: 6, max: 20, step: 1, value: 12 },
    breeze: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#ff8069', '#dfa05a', '#9aa868', '#6f9a94', '#7486a8', '#fff4ec']),
  light: bands(['#e2452c', '#d98a1f', '#7f9a3a', '#2f8f86', '#4a68b0', '#2a1c1a']),
}

export const PAPER: BuiltInSource = {
  source: {
    name: 'Paper',
    look: 'both',
    corners: 0.8,
    grain: 0.5,
    dark: {
      base: '#1d2026',
      text: '#e7e8ec',
      accent: '#ff8069',
      colors: {
        ...BANDS.dark,
        sidebar: '#14161b',
        selected: '#40292f',
        bubble: '#4f2e33',
        tray: '#23262d',
      },
      wallpaper: { ...WALLPAPER, still: '#1d2026', shade: 30 },
    },
    light: {
      base: '#fdfdfe',
      text: '#1d1f2a',
      accent: '#cc3418',
      colors: {
        ...BANDS.light,
        sidebar: '#e6e9f5',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#d2d8ee',
        bubble: '#fbe0da',
        tray: '#eceef7',
      },
      wallpaper: { ...WALLPAPER, still: '#fdfdfe', shade: 30 },
    },
  },
  program: `// Low sun through a blind onto a white wall, and an olive branch that moves outside the window.
vec2 spin(vec2 p, float a) {
  return vec2(cos(a) * p.x + sin(a) * p.y, cos(a) * p.y - sin(a) * p.x);
}

// The shadow of one branch, 0 to 1: a thin stem that bends, and narrow leaves in pairs.
float branch(vec2 p, vec2 root, float lean, float long_, float t, float soft) {
  float sway = breeze * (0.035 * sin(t * 0.5 + lean) + 0.014 * sin(t * 1.3 + lean * 3.0));
  vec2 q = spin(p - root, lean + sway) / long_;
  if (q.x < -0.05 || q.x > 1.15 || abs(q.y - 0.16 * q.x * q.x) > 0.24) return 0.0;
  soft /= long_;
  float shade = smoothstep(0.0025 + soft, 0.0, abs(q.y - 0.16 * q.x * q.x)) * step(0.0, q.x) * step(q.x, 0.98);
  for (int i = 0; i < 20; i++) {
    float n = float(i);
    float along = 0.10 + 0.088 * floor(n * 0.5) + 0.030 * mod(n, 2.0) + 0.012 * sin(n * 2.4);
    float side = mod(n, 2.0) * 2.0 - 1.0;
    float shake = breeze * 0.12 * sin(t * 0.9 + n * 1.7 + lean);
    vec2 l = spin(q - vec2(along, 0.16 * along * along), side * (0.62 + 0.12 * sin(n * 1.9)) + 0.32 * along + shake);
    float far = 0.200 * (1.0 - 0.45 * along) * (0.86 + 0.14 * sin(n * 3.1));
    float u = clamp(l.x / far, 0.0, 1.0);
    float half_ = 0.115 * far * sin(3.1416 * pow(u, 0.8));
    float leaf = smoothstep(soft, -soft, abs(l.y - 0.10 * side * far * u * u) - half_);
    shade = max(shade, leaf * smoothstep(-soft, soft, l.x) * smoothstep(far + soft, far - soft, l.x));
  }
  return shade;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float wide = size.x / size.y;
  vec2 p = vec2(uv.x * wide, uv.y);
  // The light falls in from the upper right and is spent before it reaches the words on the left.
  vec2 q = spin(p - vec2(wide, 1.0), 0.42);
  float reach = clamp(-q.x / 1.30, 0.0, 1.0);
  float soft = mix(0.05, 0.42, reach);
  float at = q.y * slats + 0.06 * sin(q.x * 1.4);
  float wave = abs(fract(at) - 0.5) * 2.0;
  float open = 1.0 - smoothstep(0.62 - soft, 0.62 + soft, wave);
  float blur = mix(0.004, 0.045, reach);
  float across = q.x + q.y * 0.16;
  float bar = smoothstep(0.017 + blur, 0.017 - blur, abs(across + 0.46));
  // One pane ends below, the other goes on past the edge.
  float pane = smoothstep(-1.10 - blur, -1.10 + blur, q.y);
  float sun = open * (1.0 - bar) * pane;
  float near = branch(p, vec2(wide + 0.03, 0.93), 3.50, 0.78, t, 0.0035);
  float farther = branch(p, vec2(wide - 0.26, 1.05), 4.08, 0.92, t * 0.9 + 4.0, 0.013);
  sun *= (1.0 - 0.92 * near) * (1.0 - 0.72 * farther);

  float fall = smoothstep(1.0, 0.36, reach) * smoothstep(0.26, 0.62, uv.x + 0.22 * uv.y);
  float pass = 0.94 + 0.06 * sin(t * 0.13);
  // By day the wall is white and the shadow the sky's blue; by night the last red of the sun comes
  // in. Where one turns into the other the light is a little warmer.
  vec3 cool = dark ? base * vec3(0.68, 0.70, 0.82) : mix(base, vec3(0.50, 0.60, 0.92), 0.34);
  vec3 lit = dark ? mix(base, mix(vec3(0.98, 0.40, 0.36), vec3(0.62, 0.25, 0.50), reach), 0.46) : vec3(1.0);
  float rim = 4.0 * sun * (1.0 - sun);
  vec3 wall = mix(cool, lit, sun * pass);
  wall = mix(wall, dark ? vec3(0.98, 0.52, 0.40) : vec3(1.0, 0.74, 0.70), rim * (dark ? 0.10 : 0.26));
  return mix(base, wall, fall);
}
`,
}
