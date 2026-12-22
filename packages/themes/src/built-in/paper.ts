import type { BuiltInSource } from './source.js'

export const PAPER: BuiltInSource = {
  source: {
    name: 'Paper',
    look: 'light',
    base: '#fbf9f4',
    text: '#23201c',
    accent: '#c93a22',
    corners: 0.8,
    wallpaper: {
      program: 'blinds.glsl',
      still: '#f4f1ea',
      shade: 45,
      sliders: {
        slats: { label: 'Slats', min: 5, max: 18, step: 1, value: 10 },
        breeze: { label: 'Breeze', min: 0, max: 1, step: 0.05, value: 0.4 },
      },
    },
  },
  program: `// Late sun through a blind onto a paper wall, and a branch that moves in front of the window.
vec2 spin(vec2 p, float a) {
  return vec2(cos(a) * p.x + sin(a) * p.y, cos(a) * p.y - sin(a) * p.x);
}

// The shadow of one branch, 0 to 1; its leaves stand in pairs and grow smaller to the tip.
float branch(vec2 p, vec2 root, float lean, float t, float soft) {
  float sway = breeze * (0.045 * sin(t * 0.5 + lean) + 0.018 * sin(t * 1.2 + lean * 3.0));
  vec2 q = spin(p - root, lean + sway);
  float arch = 0.22 * q.x * q.x;
  float shade = smoothstep(0.0045 + soft, 0.0, abs(q.y - arch)) * step(0.0, q.x) * step(q.x, 0.86);
  for (int i = 0; i < 14; i++) {
    float n = float(i);
    float along = 0.10 + 0.115 * floor(n * 0.5) + 0.04 * mod(n, 2.0);
    float side = mod(n, 2.0) * 2.0 - 1.0;
    float shake = breeze * 0.10 * sin(t * 0.8 + n * 1.7 + lean);
    vec2 l = spin(q - vec2(along, 0.22 * along * along), side * (0.85 - 0.35 * along) + shake);
    float far = 0.235 * (1.0 - 0.55 * along);
    float u = clamp(l.x / far, 0.0, 1.0);
    float half_ = 0.23 * far * sin(3.1416 * pow(u, 0.70)) - soft * 0.7 * smoothstep(0.55, 1.0, u);
    float leaf = smoothstep(soft, -soft, abs(l.y - 0.10 * far * u * u) - half_);
    shade = max(shade, leaf * smoothstep(-soft, soft, l.x) * smoothstep(far + soft, far - soft, l.x));
  }
  return shade;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float wide = size.x / size.y;
  vec2 p = vec2(uv.x * wide, uv.y);
  vec2 q = spin(p - vec2(wide * 0.5, 0.5), 0.34);
  // The further from the window, the softer every edge.
  float away = clamp(0.5 - q.x / wide * 0.9, 0.0, 1.0);
  float soft = mix(0.07, 0.34, away);
  float at = q.y * slats + 0.10 * sin(q.x * 1.3);
  float wave = abs(fract(at) - 0.5) * 2.0;
  float open = 1.0 - smoothstep(0.66 - soft, 0.66 + soft, wave);
  float frame = mix(0.006, 0.040, away);
  float across = q.x + q.y * 0.20;
  float bars = smoothstep(0.030 + frame, 0.030 - frame, abs(across - 0.34));
  bars = max(bars, smoothstep(0.030 + frame, 0.030 - frame, abs(across + 0.62)));
  float sun = open * (1.0 - bars);
  float blur = mix(0.004, 0.020, away);
  float leaf = branch(p, vec2(wide + 0.04, 0.98), 3.62, t, blur);
  leaf = max(leaf, branch(p, vec2(-0.05, 0.02), 0.62, t, blur * 1.6) * 0.8);
  sun *= 1.0 - leaf;
  float pass = 0.90 + 0.10 * sin(t * 0.10);
  // Shadows on a warm wall are a little cool. By night it is the moon that comes in.
  vec3 shade = dark ? base * 0.74 : mix(base, vec3(0.55, 0.52, 0.49), 0.24);
  vec3 low = mix(shade, base, 0.35 * away);
  vec3 bright = dark ? mix(base, text, mix(0.20, 0.10, away)) : mix(base, vec3(1.0, 0.985, 0.94), 0.8);
  return mix(low, bright, sun * pass) + (hash(px) - 0.5) / 160.0;
}
`,
}
