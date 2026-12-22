import type { BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'garden.glsl',
  sliders: {
    rake: { label: 'Rake', min: 14, max: 40, step: 1, value: 24 },
    sun: { label: 'Sun', min: 0, max: 1, step: 0.05, value: 0.3 },
  },
}

export const SAND: BuiltInSource = {
  source: {
    name: 'Sand',
    look: 'both',
    corners: 1.3,
    dark: {
      base: '#12151c',
      text: '#ece2cf',
      accent: '#e2c48d',
      wallpaper: { ...WALLPAPER, still: '#12151c', shade: 58 },
    },
    light: {
      base: '#efe6d3',
      text: '#151b2a',
      accent: '#1e4a86',
      // Sheets of paper lie on the sand, or a long chat would be one field of beige.
      colors: {
        sidebar: '#e1d5bb',
        card: '#fbf6ea',
        prompt: '#fbf6ea',
        selected: '#d5c7a7',
        code: '#faf5e8',
        well: '#e8dec8',
      },
      wallpaper: { ...WALLPAPER, still: '#efe6d3', shade: 62 },
    },
  },
  program: `// A raked garden: the lines in the sand run round three stones, and the sun goes round slowly.
vec2 push(vec2 p, vec2 at, float r) {
  vec2 q = p - at;
  return vec2(q.y * r * r / max(dot(q, q), r * r * 0.25), length(q) - r);
}

float lines(vec2 p, vec2 a, vec2 b, vec2 c) {
  float bend = push(p, a, 128.0).x + push(p, b, 62.0).x + push(p, c, 84.0).x;
  return p.y - bend + 15.0 * sin(p.x * 0.0037 + 0.6) + 6.0 * sin(p.x * 0.0083 + 2.0);
}

float stone(vec2 p, vec2 at, float r, float turn) {
  vec2 q = p - at;
  float a = atan(q.y, q.x) + turn;
  return length(q) - r * (0.80 + 0.055 * sin(a * 2.0) + 0.035 * sin(a * 3.0 + 1.0) + 0.012 * sin(a * 7.0));
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = px / size.y * 1000.0;
  float right = size.x / size.y * 1000.0;
  vec2 a = vec2(right - 236.0, 236.0);
  vec2 b = vec2(right - 74.0, 470.0);
  vec2 c = vec2(150.0, 770.0);
  float turn = 0.75 + t * 0.10 * sun;
  vec2 sky = vec2(cos(turn), sin(turn));

  float here = lines(p, a, b, c);
  vec2 way = vec2(lines(p + vec2(1.0, 0.0), a, b, c) - here, lines(p + vec2(0.0, 1.0), a, b, c) - here);
  float tight = length(way);
  way /= max(tight, 0.001);
  float at = fract(here / rake);
  float ridge = -sin(at * 6.2832) - 0.30 * sin(at * 12.566);
  // Close to a stone the lines run together; there the sand lies smooth.
  float near = min(min(push(p, a, 128.0).y, push(p, b, 62.0).y), push(p, c, 84.0).y);
  float deep = smoothstep(0.0, 16.0, near) * smoothstep(3.2, 1.6, tight) * smoothstep(0.10, 0.5, tight);
  float broad = noise(p * 0.0032 + 3.0) - 0.5;
  float level = 0.50 + 0.40 * ridge * dot(way, sky) * deep + 0.22 * broad;

  float d = min(min(stone(p, a, 128.0, 0.4), stone(p, b, 62.0, 2.0)), stone(p, c, 84.0, 3.4));
  vec2 q = p + sky * 30.0;
  float over = min(min(stone(q, a, 128.0, 0.4), stone(q, b, 62.0, 2.0)), stone(q, c, 84.0, 3.4));
  float shadow = smoothstep(16.0, -10.0, over);

  vec3 low = dark ? base * 0.80 : mix(base, vec3(0.50, 0.34, 0.15), 0.34);
  vec3 high = dark ? mix(base, accent, 0.58) : mix(base, vec3(1.0, 0.98, 0.92), 0.55);
  level = clamp(level, 0.0, 1.0);
  // By night only the crests catch the light.
  vec3 colour = mix(low, high, dark ? level * level * level : level);
  colour = mix(colour, dark ? base * 0.35 : mix(low, text, 0.42), shadow * 0.8);

  vec2 heart = d == stone(p, a, 128.0, 0.4) ? (p - a) / 128.0 : d == stone(p, b, 62.0, 2.0) ? (p - b) / 62.0 : (p - c) / 84.0;
  float face = clamp(0.42 + 0.62 * dot(heart, sky), 0.0, 1.0);
  float grain = 0.82 + 0.36 * (fbm(p * 0.045) - 0.5);
  vec3 rock = dark ? mix(base * 0.42, mix(base, text, 0.26), face * face * grain) : mix(text * 0.85, mix(text, base, 0.36), face * face * grain);
  return mix(colour, rock, smoothstep(1.0, -1.0, d));
}
`,
}
