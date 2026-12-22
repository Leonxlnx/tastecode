import type { BuiltInSource } from './source.js'

export const SIGNAL: BuiltInSource = {
  source: {
    name: 'Signal',
    look: 'dark',
    base: '#0a0a0a',
    text: '#ededed',
    accent: '#ff5a1f',
    corners: 0.6,
    wallpaper: {
      program: 'signal.glsl',
      still: '#0a0a0a',
      shade: 60,
      sliders: {
        height: { label: 'Height', min: 0, max: 1, step: 0.05, value: 0.6 },
        speed: { label: 'Speed', min: 0, max: 1, step: 0.05, value: 0.4 },
      },
    },
  },
  program: `// One long recording, written line under line. Only one of the lines is the signal.
float lift(float x, float n, float t, float signal) {
  float centre = 0.60 + 0.16 * sin(n * 0.21) + 0.05 * sin(n * 0.9);
  float far = (x - centre) / (0.20 + 0.05 * sin(n * 0.37));
  float hill = exp(-far * far);
  float a = noise(vec2(x * 11.0 + n * 7.3, n * 0.35 + t));
  float b = noise(vec2(x * 31.0 - n * 3.1, n + t * 1.7));
  // The lines just in front of the signal lie low, so nothing hides it.
  float calm = n < signal ? clamp((signal - n - 0.5) / 11.0, 0.0, 1.0) : 1.0;
  float own = 1.0 - min(abs(n - signal), 1.0);
  return (hill * (a * a * 1.15 + b * 0.32 * a) * (calm + 0.35 * own)) + 0.018 * b;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float gap = 17.0;
  float reach = 60.0 + 190.0 * height;
  float clock = t * speed * 0.22;
  float row = floor(px.y / gap) + 1.0;
  float rows = size.y / gap;
  float signal = floor(rows * 0.27);
  vec3 colour = base;
  float open = 1.0;
  for (int i = 0; i < 17; i++) {
    float n = row - 16.0 + float(i);
    float y = n * gap + reach * lift(uv.x, n, clock, signal);
    float next = n * gap + reach * lift(uv.x + 2.0 / size.x, n, clock, signal);
    float lean = (next - y) / 2.0;
    float off = (px.y - y) / sqrt(1.0 + lean * lean);
    float one = 1.0 - min(abs(n - signal), 1.0);
    float ink = 1.0 - smoothstep(mix(0.35, 0.8, one), mix(1.15, 1.7, one), abs(off));
    float fade = smoothstep(0.62, 0.05, n / rows);
    float loud = smoothstep(0.03, 0.5, (y - n * gap) / reach);
    vec3 grey = mix(base, text, fade * mix(0.17, 0.62, loud));
    colour = mix(colour, mix(grey, accent, one), ink * open);
    open *= step(0.0, off);
  }
  return colour;
}
`,
}
