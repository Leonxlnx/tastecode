/**
 * The colours of a look for the small windows of Settings › Appearance, whichever look the page itself
 * has. A theme names them; for the app's own two they stand here as the stylesheets have them.
 */
import type { Look } from '../../theme'
import type { ThemesView } from '../themes/store'

const OWN: Record<Look, Record<string, string>> = {
  dark: {
    ground: '#090909',
    page: '#131313',
    text: '#e6e6e7',
    soft: '#a2a2a6',
    faint: '#86868b',
    chosen: '#232325',
    bubble: 'rgb(255 255 255 / 6%)',
    box: '#1c1c1e',
    edge: 'rgb(255 255 255 / 10%)',
    well: '#171718',
  },
  light: {
    ground: '#f3f4f6',
    page: '#ffffff',
    text: '#1f1f22',
    soft: '#5c5c63',
    faint: '#6f6f76',
    chosen: '#e5e7eb',
    bubble: '#f3f4f6',
    box: '#ffffff',
    edge: 'rgb(0 0 0 / 10%)',
    well: '#fafafb',
  },
}

/** As the custom properties styles/features/looks.css draws a small window with, for the colours of
    the look's theme, if it has one of its own. */
export function coloursOf(look: Look, theme: ThemesView['colours'][Look]): Record<string, string> {
  const own = OWN[look]
  const all: Record<string, string> = theme
    ? {
        ground: theme.sidebar,
        page: theme.base,
        text: theme.text,
        soft: theme['text-soft'],
        faint: theme['text-faint'],
        chosen: theme.selected,
        bubble: theme.bubble,
        box: theme.prompt,
        edge: theme['prompt-edge'],
        well: theme.code,
      }
    : own
  return {
    ...Object.fromEntries(Object.entries(all).map(([name, value]) => [`--m-${name}`, value])),
    // The violet of the app is a theme's accent (features/models.css); the page's own look must not
    // give the other one's.
    '--th-action': theme ? theme.accent : 'initial',
    '--th-on-action': theme ? theme['on-accent'] : 'initial',
  }
}
