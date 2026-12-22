import type { BuiltInSource } from './source.js'

export const PIXEL: BuiltInSource = {
  source: {
    name: 'Pixel',
    look: 'dark',
    base: '#0e1020',
    text: '#f4ead2',
    accent: '#ff7a5c',
    corners: 0,
    wallpaper: {
      program: 'clouds.glsl',
      still: '#0e1020',
      shade: 0,
      sliders: {
        dots: { label: 'Dots', min: 2, max: 8, step: 1, value: 4 },
        wind: { label: 'Wind', min: 0, max: 1, step: 0.05, value: 0.4 },
      },
    },
  },
  program: `// Clouds over a low sun, in four colours and nothing between them but dots.
float mass(vec2 p, float t) {
  float drift = t * wind * 0.03;
  float big = noise(vec2(p.x * 1.25 + drift, p.y * 1.7));
  float puff = fbm(vec2(p.x * 3.2 + drift * 1.6, p.y * 4.2 + 3.0));
  float floor_ = smoothstep(0.62, -0.05, p.y + 0.10 * sin(p.x * 1.7 + 0.4));
  return big * 0.55 + puff * 0.75 + floor_ * 0.95 - 1.12;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  float cell = floor(dots);
  vec2 at = floor(px / cell);
  vec2 p = (at + 0.5) * cell / size.y;
  float wide = size.x / size.y;
  vec3 blue = vec3(0.17, 0.29, 0.82);
  vec3 cream = vec3(1.0, 0.89, 0.68);

  float up = p.y;
  float glow = clamp(0.62 - up * 0.72, 0.0, 1.0);
  vec2 heart = (vec2(p.x / wide, p.y) - vec2(0.5, 0.56)) / vec2(0.27, 0.17);
  float still_ = 1.0 - 0.65 * exp(-pow(length(heart), 4.0));
  float night = dither(at, glow * glow * 0.95 * still_, 1.0);
  vec3 colour = mix(base, blue, night);

  vec2 sun = vec2(wide - 0.27, 0.56);
  float round_ = length(p - sun);
  float disc = step(round_, 0.155);
  float burn = dither(at + 3.0, clamp(1.15 - (sun.y + 0.155 - p.y) * 1.9, 0.0, 1.0), 1.0);
  colour = mix(colour, mix(accent, cream, 1.0 - burn), disc);

  float here = mass(p, t);
  if (here > 0.0) {
    vec2 way = normalize(sun - p) * 0.07;
    float lit = clamp((here - mass(p + way, t)) * 2.6 + 0.42, 0.0, 1.0);
    lit *= mix(0.55, 1.0, smoothstep(0.0, 0.45, up));
    float edge = smoothstep(0.0, 0.10, here);
    float level = dither(at, mix(0.95, lit, edge), 3.0) * 3.0;
    colour = level < 0.5 ? base : level < 1.5 ? blue : level < 2.5 ? accent : cream;
  }
  return colour;
}
`,
}
