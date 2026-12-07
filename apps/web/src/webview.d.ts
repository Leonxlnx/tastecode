/**
 * Electron's <webview> (the right panel's browser), as JSX. Its methods and events are
 * typed where it's used (panel/Browser.tsx).
 */
import 'react'

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string
        partition?: string
      }
    }
  }
}
