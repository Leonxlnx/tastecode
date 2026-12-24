import { bands, type BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'sea.glsl',
  sliders: {
    light: { label: 'Sun glow', min: 0, max: 1, step: 0.05, value: 0.7 },
    tide: { label: 'Waves', min: 0, max: 1, step: 0.05, value: 0.5 },
  },
}

const BANDS = {
  dark: bands(['#ff9a72', '#ec7886', '#b076ae', '#6f80c2', '#3f8ab4', '#fff0e0']),
  light: bands(['#f08a50', '#e06a62', '#a8709c', '#6484c0', '#3a94c0', '#12222f']),
}

export const DAYBREAK: BuiltInSource = {
  source: {
    name: 'Daybreak',
    look: 'both',
    corners: 1.4,
    dark: {
      base: '#0f1e2e',
      text: '#dde9f3',
      accent: '#ffb98a',
      colors: {
        ...BANDS.dark,
        sidebar: '#081522',
        selected: '#1c3a55',
        bubble: '#1f425f',
        tray: '#152738',
      },
      wallpaper: { ...WALLPAPER, still: '#0f1e2e', shade: 0 },
    },
    light: {
      base: '#f2f8fd',
      text: '#12222f',
      accent: '#b24a18',
      colors: {
        ...BANDS.light,
        sidebar: '#cfe4f3',
        card: '#ffffff',
        prompt: '#ffffff',
        selected: '#aed0ea',
        bubble: '#ffddc5',
        tray: '#dfecf6',
      },
      wallpaper: { ...WALLPAPER, still: '#c3dffa', shade: 0 },
    },
  },
  program: `// The sea as the sun comes up: one light on the horizon, and its path on the water under it.
const float LINE = 0.300;
// Clear of the bands of New chat, which stand over the picture from its left.
const float SUN = 0.935;

vec3 sky(float x, float up, float t) {
  vec3 high = dark ? base * vec3(0.72, 0.78, 0.86) : mix(base, vec3(0.50, 0.75, 0.97), 0.62);
  vec3 cold = dark ? vec3(0.20, 0.38, 0.54) : vec3(0.76, 0.90, 1.0);
  vec3 warm = dark ? vec3(1.0, 0.60, 0.38) : vec3(1.0, 0.80, 0.735);
  float side = (x - SUN) * size.x / size.y;
  // Away from the sun it is still night, so what is written on the left stays easy to read.
  float day = dark ? smoothstep(0.12, 0.72, x) : 1.0;
  float near = dark ? 4.4 : 1.6;
  vec3 colour = mix(high, cold, exp(-up * 4.2) * mix(0.34, 1.0, day));
  // The brightest place is the horizon itself; the glow stands on it like a low dome.
  float band = exp(-up * 15.0) * (0.42 * day * day + 0.58 * exp(-side * side * near));
  float dome = exp(-(side * side * (near + 0.8) + up * up * 16.0));
  float lit = clamp((dark ? 0.70 : 0.85) * band + (dark ? 0.50 : 0.60) * dome, 0.0, 0.95);
  // Blue and orange alone would meet in grey: where the light is weak it is rose first.
  vec3 rose = dark ? vec3(0.70, 0.30, 0.44) : vec3(0.97, 0.77, 0.90);
  colour = mix(colour, mix(rose, warm, smoothstep(0.10, dark ? 0.80 : 0.95, lit)), min(light * (dark ? 1.0 : 1.4), 1.0) * lit);
  // A few long clouds, lit from below.
  vec2 at = vec2(x * 1.9 + t * 0.0016, up * 15.0);
  float bank = fbm(at + 3.0) * smoothstep(0.03, 0.12, up) * smoothstep(0.52, 0.20, up);
  float cloud = smoothstep(0.50, 0.70, bank);
  colour = mix(colour, mix(high, cold, dark ? 0.25 : 0.0), cloud * (dark ? 0.55 : 0.45));
  colour = mix(colour, warm, light * smoothstep(0.44, 0.54, bank) * (1.0 - cloud) * exp(-up * 7.0) * exp(-side * side * 1.2) * 0.5);
  float disc = length(vec2(side, up - 0.004));
  colour = mix(colour, warm, light * exp(-disc * 26.0) * 0.7);
  return mix(colour, mix(warm, vec3(1.0, 0.95, 0.84), dark ? 0.70 : 0.95), smoothstep(0.0185, 0.0150, disc));
}

vec3 paint(vec2 uv, vec2 px, float t) {
  if (uv.y > LINE) {
    // The open tab stands on the upper left corner: there the sky is the page's own colour.
    vec2 off = vec2(px.x / 520.0, (size.y - px.y) / 190.0);
    return mix(sky(uv.x, uv.y - LINE, t), base, exp(-dot(off, off)));
  }
  float down = LINE - uv.y;
  float wide = size.x / size.y;
  float side = (uv.x - SUN) * wide;
  float far = 1.0 / (down + 0.018);
  float run = t * tide;
  vec2 sea = vec2(side * far, far * 3.2);
  float swell = noise(vec2(sea.x * 0.42 + run * 0.08, sea.y * 1.0 + run * 0.50));
  float chop = noise(vec2(sea.x * 1.5 - run * 0.16, sea.y * 2.9 + run * 0.95));
  float fine = noise(vec2(sea.x * 4.4 + run * 0.14, sea.y * 7.5 + run * 1.8));
  float finest = noise(vec2(sea.x * 10.0 - run * 0.2, sea.y * 17.0 + run * 2.6));
  float close = down / LINE;
  float wave = swell * 0.34 + chop * 0.30 + mix(fine * 0.36, fine * 0.20 + finest * 0.16, close);
  vec3 deep = dark ? base * vec3(0.50, 0.58, 0.66) : mix(base, vec3(0.30, 0.58, 0.84), 0.52);
  vec3 above = sky(uv.x, down * 0.75 + 0.012, t);
  vec3 colour = mix(deep, above, mix(dark ? 0.80 : 0.92, 0.26, smoothstep(0.0, dark ? 0.85 : 0.60, close)));
  // Quieter towards the bottom edge, where the waves are large.
  float loud = mix(1.0, 0.40, smoothstep(0.10, 1.0, close));
  colour *= 1.0 + (dark ? 0.34 : 0.10) * loud * (smoothstep(0.34, 0.66, wave) - 0.55);
  float path = exp(-pow(side / (0.030 + down * 0.62), 2.0));
  float glint = smoothstep(0.50, 0.60, wave + 0.10 * path - 0.06 * close);
  vec3 gold = dark ? vec3(1.0, 0.68, 0.46) : vec3(1.0, 0.90, 0.90);
  colour = mix(colour, gold, light * path * glint * mix(0.95, 0.50, close));
  colour = mix(colour, gold, light * exp(-down * 90.0) * ((dark ? 0.06 : 0.25) + 0.55 * exp(-side * side * (dark ? 5.0 : 2.0))));
  return colour;
}
`,
}
