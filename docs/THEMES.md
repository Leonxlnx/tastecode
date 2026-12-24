# Themes

A theme is a file in the `themes` folder of the app's data folder: `<id>.json`, or
`<id>/theme.json` when it brings a wallpaper program or pictures, which sit beside it. The id is the
file's name: small letters, digits and dashes. Save the file and the open app changes at once.

Agents use `theme_write` and `theme_use`; the text you are reading is what `theme_list` returns.
The themes that come with the app cannot be changed, only copied; `theme_read` shows how each is
written.

## The smallest theme

```json
{ "name": "Harbour", "look": "dark", "base": "#10161c", "text": "#d5dee6", "accent": "#6fb7c9" }
```

Everything else is worked out from `base` (the page), `text` and `accent` (buttons, focus, links, a
breath of it in your words and the chosen row). Colours are `#rrggbb`, `rgb()`, `hsl()` or `oklch()`.

## Every value

| Key                             | What it is                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `name`                          | The name people see.                                                          |
| `look`                          | `"dark"`, `"light"`, or `"both"` with a `dark` and a `light` block.           |
| `base`, `text`, `accent`        | The three colours. Without `accent`, the text's colour is the emphasis.       |
| `colors`                        | Any single colour by name, over the worked-out one (names below).             |
| `fonts.interface`, `fonts.code` | An installed font by name; without one, the app's title font.                 |
| `corners`                       | `0` square, `1` as the app, `2` twice as round. The prompt bar keeps its own. |
| `grain`                         | New chat's cells: `0.5` fine, `1` as the app; from `1.5` with stepped edges.  |
| `wallpaper`                     | Behind the New chat page: a program, a picture or a colour (below).           |

A `dark` or `light` block holds `base`, `text`, `accent`, `colors` and `wallpaper`; what a block
leaves out comes from the top of the file. `fonts`, `corners` and `grain` stand at the top.

Text reaches a contrast of 4.5 wherever it sits, also in code and on changed lines; what is switched
off 3.5, controls 3. A colour that does not is moved until it does, and the theme's problems say which one, from what, to what. A wrong value is
left out and named the same way; the rest of the theme still works.

## Colour names

Surfaces: `sidebar` `card` `prompt` `tray` `menu` `menu-tray` `selected` `bubble` (your words in a
chat) `code` `well`

Fills and lines: `overlay` `hover` `fill` `fill-strong` `raised` `knob` `picture` `line` `edge`
`prompt-edge` `outline` `scrim` `frame` (a line around the page, the open tab and bubbles; none by
itself)

Text: `text-strong` `text-soft` `text-faint` `text-off`

Pressed and chosen: `accent-hover` `on-accent` `ink-hover` `on-ink` `focus` `selection`

New chat: `band-1` `band-2` `band-3` `band-4` `band-5`, one for each chat's band from the prompt bar
outwards, and `band-light`, the light on them (on a light look the ink of their words). Any five
colours work: the bands are mixed from them so that words read at 4.5, the first the strongest. A
first band of a light colour (lightness .74 and up, as `#ff9c63`) is worn as it is, with dark words.
Left out, they walk on from the accent. A chat keeps the colour of the band it was opened from: over
its title, on its tab and on its row while it works.

States: `attention` `warning` `error` `added` `removed` `added-fill` `removed-fill`

Code: `code-keyword` `code-string` `code-number` `code-type` `code-function` `code-property`
`code-attribute` `code-escape` `code-punctuation` `code-comment`

Terminal: `terminal` `terminal-text` `terminal-cursor` `terminal-selection`, and `terminal-black`
`-red` `-green` `-yellow` `-blue` `-magenta` `-cyan` `-white`, each also as `terminal-bright-…`
Left out, `terminal` is the panel’s own colour, `base`.

Makers' marks: `mark-anthropic` `mark-grok`

## Wallpaper

`{ "color": "#0b0d16" }`, or `{ "picture": "city.webp", "shade": 50 }`, or a program:

```json
{
  "program": "rain.glsl",
  "picture": "city.webp",
  "still": "#0b0d16",
  "shade": 45,
  "sliders": { "rain": { "label": "Rain", "min": 0, "max": 1, "step": 0.05, "value": 0.6 } }
}
```

- `picture` (optional): a PNG, JPEG or WebP beside the file, at most 12 MB.
- `still`: the colour that stands in until the first frame, and for good if the program is stopped.
- `shade`: 0 to 100, how much of the page's colour lies over it at the left, behind the text.
- `leads`: `false` leaves New chat to the bands in full; the wallpaper then stands behind the quiet
  list only, which has no plate of its own. By itself a wallpaper leads: the bands carry their words
  at the left and come apart into it where they turn.
- `sliders` (at most 8): numbers people can move. Each is a `float` in the program by its name.

The program is GLSL (WebGL 2) with one function. `uv` runs from 0 to 1 from the bottom left, `px` is
the same point in CSS pixels, `t` is the time in seconds:

```glsl
vec3 paint(vec2 uv, vec2 px, float t) { return mix(base, accent, 0.2 * uv.y); }
```

Ready to use: `size` (page, CSS pixels), `pointer` (0 to 1; -1 when away), `dark` (bool), the
colours `base` `text` `accent` `card` (vec3), and `hash(vec2)`, `noise(vec2)`, `fbm(vec2)`,
`dither(vec2 px, float v, float steps)`, `picture(vec2 uv)`.

Rules: loops are `for (int i = 0; i < 12; i++)` with fixed numbers (512 rounds at most, three deep);
no `#` lines, `while`, `uniform`, textures or names starting with `gl_`; functions stand before their
use; 32 KB. It holds still while the window is hidden or motion is reduced. A program that does not
build, or draws too slowly for this computer, is stopped and says why.

Chats and the prompt bar stand at the left and low, and the bands turn down where the picture begins:
put what is worth seeing in the right third, keep the left calm, dark on a dark look and light on a
light one. Move slowly. A narrow window shows the bands without it.

## A complete theme

`tokyo-rain/theme.json`:

```json
{
  "name": "Tokyo rain",
  "look": "dark",
  "base": "#12131c",
  "text": "#d3d8ea",
  "accent": "#f08fb4",
  "colors": { "code-string": "#8fd0c4", "terminal": "#0e0f17", "band-5": "#3a6f8f" },
  "fonts": { "code": "Cascadia Code" },
  "corners": 1,
  "grain": 1.5,
  "wallpaper": {
    "program": "rain.glsl",
    "still": "#0f1019",
    "shade": 45,
    "sliders": {
      "rain": { "label": "Rain", "min": 0, "max": 1, "step": 0.05, "value": 0.6 },
      "neon": { "label": "Neon", "min": 0, "max": 1, "step": 0.05, "value": 0.7 }
    }
  }
}
```

`tokyo-rain/rain.glsl`:

```glsl
// Shop lights behind a wet window, and the rain that runs down it.
vec3 lights(vec2 p, float t) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    float n = float(i);
    vec2 at = vec2(hash(vec2(n, 1.0)) * 1.9 - 0.15, 0.06 + 0.42 * hash(vec2(n, 2.0)));
    float wide = 0.08 + 0.13 * hash(vec2(n, 3.0));
    vec3 tint = mix(accent, vec3(0.22, 0.62, 0.86), step(0.5, hash(vec2(n, 4.0))));
    float flicker = 0.85 + 0.15 * sin(t * (0.3 + hash(vec2(n, 5.0))) + n);
    sum += tint * flicker * exp(-dot(p - at, p - at) / (wide * wide));
  }
  return sum;
}

vec3 paint(vec2 uv, vec2 px, float t) {
  vec2 p = vec2(uv.x * size.x / size.y, uv.y);
  float bend = 0.0;
  for (int i = 0; i < 3; i++) {
    float n = float(i);
    float cell = 26.0 + 18.0 * n;
    float column = floor(px.x / cell);
    float speed = 60.0 + 90.0 * hash(vec2(column, n));
    float y = fract((px.y + t * speed) / (420.0 + 160.0 * n) + hash(vec2(column, n + 9.0)));
    float inside = 1.0 - smoothstep(0.0, 0.16, abs(fract(px.x / cell) - 0.5));
    bend += inside * smoothstep(0.75, 1.0, y) * step(hash(vec2(column, n + 5.0)), rain);
  }
  vec3 glow = lights(p + vec2(0.012, 0.05) * bend, t) * neon;
  float fog = 0.55 + 0.45 * fbm(p * 2.5 + vec2(t * 0.02, 0.0));
  float level = dither(px / 3.0, clamp(dot(glow, vec3(0.3)) * fog, 0.0, 1.0), 10.0);
  vec3 colour = base * 0.8 + normalize(glow + 0.001) * level * 0.62;
  return colour + bend * 0.035;
}
```
