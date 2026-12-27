# Themes

A theme is a file in the `themes` folder of the app's data folder: `<id>.json`, or
`<id>/theme.json`. The id is the file's or the folder's name: small letters, digits and dashes. Save
the file and the open app changes at once.

Agents use `theme_write` and `theme_use`; the text you are reading is what `theme_list` returns.
The themes that come with the app cannot be changed, only copied; `theme_read` shows how each is
written.

Use Settings → Appearance → Theme to choose a built-in or local theme for the active light or
dark look. To customize a local theme, edit its file in your text editor.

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

A `dark` or `light` block holds `base`, `text`, `accent` and `colors`; what a block leaves out comes
from the top of the file. `fonts` and `corners` stand at the top.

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

Older files may include `band-1`, `band-2`, `band-3`, `band-4`, `band-5`, `band-light`, `grain`
and `wallpaper`, with its program or picture beside the file. The app accepts these fields for
compatibility. They have no visible effect: nothing is drawn behind New chat.

States: `attention` `warning` `error` `added` `removed` `added-fill` `removed-fill`

Code: `code-keyword` `code-string` `code-number` `code-type` `code-function` `code-property`
`code-attribute` `code-escape` `code-punctuation` `code-comment`

Terminal: `terminal` `terminal-text` `terminal-cursor` `terminal-selection`, and `terminal-black`
`-red` `-green` `-yellow` `-blue` `-magenta` `-cyan` `-white`, each also as `terminal-bright-…`
Left out, `terminal` is the panel’s own colour, `base`.

Makers' marks: `mark-anthropic` `mark-grok`

## A complete theme

`tokyo-rain.json`:

```json
{
  "name": "Tokyo rain",
  "look": "dark",
  "base": "#12131c",
  "text": "#d3d8ea",
  "accent": "#f08fb4",
  "colors": { "code-string": "#8fd0c4", "terminal": "#0e0f17" },
  "fonts": { "code": "Cascadia Code" },
  "corners": 1
}
```
