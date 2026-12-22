import type { BuiltInSource } from './source.js'

const WALLPAPER = {
  program: 'tide.glsl',
  sliders: {
    light: { label: 'First light', min: 0, max: 1, step: 0.05, value: 0.6 },
    tide: { label: 'Tide', min: 0, max: 1, step: 0.05, value: 0.5 },
  },
}

export const DAYBREAK: BuiltInSource = {
  source: {
    name: 'Daybreak',
    look: 'both',
    corners: 1.4,
    dark: {
      base: '#101c29',
      text: '#dbe7f1',
      accent: '#f3b58d',
      wallpaper: { ...WALLPAPER, still: '#101c29', shade: 40 },
    },
    light: {
      base: '#f1f6fa',
      text: '#13212d',
      accent: '#b9532a',
      wallpaper: { ...WALLPAPER, still: '#f1f6fa', shade: 34 },
    },
  },
  program: `// The sea just before the sun: a thin warm line far out, and the tide coming in under it.
vec3 sky(vec2 p, float up, float t) {
  // On a light page the sun is up: the same sky, pale all the way.
  vec3 night = dark ? base * 0.78 : base;
  vec3 cold = dark ? vec3(0.36, 0.56, 0.73) : mix(base, vec3(0.45, 0.66, 0.80), 0.72);
  float near = exp(-pow((p.x - 0.46) * 1.15, 2.0));
  vec3 colour = mix(night, cold, 0.74 * exp(-up * 3.6));
  colour = mix(colour, mix(cold, accent, 0.62), light * near * 0.62 * exp(-up * 9.0));
  colour = mix(colour, mix(accent, vec3(1.0, 0.92, 0.80), 0.35), light * near * exp(-up * 34.0));
  // Long flat clouds, dark above and warm along their lower edge.
  vec2 at = vec2(p.x * 0.75 + t * 0.004, up * 12.0 + 4.0);
  float bank = fbm(at);
  float under = fbm(at - vec2(0.0, 0.16));
  float room = smoothstep(0.70, 0.12, up) * smoothstep(0.015, 0.06, up);
  float cloud = smoothstep(0.50, 0.62, bank) * room;
  colour = mix(colour, mix(night, cold, (dark ? 0.30 : 0.62) * exp(-up * 2.0)), cloud * 0.85);
  float rim = clamp((bank - under) * 7.0, 0.0, 1.0) * smoothstep(0.47, 0.55, bank) * room;
  return mix(colour, mix(cold, accent, near * light), rim * 0.75 * exp(-up * 4.5));
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = vec2((uv.x - 0.5) * size.x / size.y, uv.y);
  float line = 0.285;
  vec3 colour;
  if (uv.y > line) {
    colour = sky(p, uv.y - line, t);
  } else {
    float down = line - uv.y;
    float far = 1.0 / (down + 0.022);
    float run = t * tide;
    vec2 sea = vec2(p.x * far, far * 3.0);
    float swell = noise(vec2(sea.x * 0.55 + run * 0.10, sea.y * 0.9 + run * 0.55));
    float chop = noise(vec2(sea.x * 1.7 - run * 0.20, sea.y * 2.3 + run * 0.95));
    float fine = noise(vec2(sea.x * 4.6 + run * 0.15, sea.y * 5.2 + run * 1.7));
    float wave = swell * 0.40 + chop * 0.36 + fine * 0.24;
    vec3 deep = dark ? base * 0.55 : mix(base, vec3(0.30, 0.50, 0.63), 0.62);
    colour = mix(deep, sky(p, down * 0.9 + 0.03, t), mix(0.72, 0.38, down / line));
    colour *= mix(dark ? 0.74 : 0.90, dark ? 1.10 : 1.05, smoothstep(0.35, 0.68, wave));
    float path = exp(-pow((p.x - 0.46) / (0.035 + down * 0.95), 2.0));
    float glint = smoothstep(0.545, 0.60, wave) * path * light;
    float cool = smoothstep(0.60, 0.68, wave) * (1.0 - path);
    colour = mix(colour, dark ? vec3(0.42, 0.61, 0.76) : base, cool * 0.34 * mix(1.0, 0.35, down / line));
    colour = mix(colour, mix(accent, vec3(1.0, 0.92, 0.80), 0.30), glint * mix(0.95, 0.55, down / line));
    colour = mix(colour, dark ? base * 0.6 : deep, smoothstep(0.004, 0.0, down) * 0.45);
  }
  return colour + (hash(px) - 0.5) / 180.0;
}
`,
}
