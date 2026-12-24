import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'window.glsl',
  leads: false,
  sliders: {
    slats: { label: 'Number of slats', min: 6, max: 20, step: 1, value: 12 },
    dots: { label: 'Dot size', min: 2, max: 8, step: 1, value: 3 },
    breeze: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
  },
}

const BANDS = {
  dark: bands(['#f0b35c', '#f2705a', '#b0648f', '#7078b8', '#5b93a4', '#fff4ec']),
  light: bands(['#e2452c', '#f0a01c', '#7f9a3a', '#2f8f86', '#4a68b0', '#2a1c1a']),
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
        selected: '#282c37',
        bubble: '#333a4c',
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
        bubble: '#dfe4f6',
        tray: '#eceef7',
      },
      wallpaper: { ...WALLPAPER, still: '#fdfdfe', shade: 30 },
    },
  },
  program: `// Low sun through a blind onto a wall, and an olive branch that moves outside the window: one blue,
// printed on the page in dots.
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
  float cell = floor(dots);
  vec2 cellAt = floor(px / cell);
  vec2 p = (cellAt + 0.5) * cell / size.y;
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

  float fall = smoothstep(1.0, 0.30, reach) * smoothstep(0.30, 0.74, p.x / wide + 0.22 * p.y);
  float pass = 0.94 + 0.06 * sin(t * 0.13);
  // By day the wall is the page and the shadow on it blue, by night the light itself is.
  float ink = (dark ? sun * pass : 1.0 - sun * pass) * fall;
  vec3 blue = dark ? vec3(0.43, 0.54, 1.0) : vec3(0.27, 0.41, 0.94);
  return mix(base, blue, dither(cellAt, ink, 4.0) * (dark ? 0.58 : 0.46));
}
`,
}
