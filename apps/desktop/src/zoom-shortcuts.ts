export type ZoomAction = 'in' | 'out' | 'reset'
export const DEFAULT_ZOOM_FACTOR = 1.1

export function isZoomAction(value: unknown): value is ZoomAction {
  return value === 'in' || value === 'out' || value === 'reset'
}

export function zoomShortcut(input: {
  key: string
  control: boolean
  meta: boolean
  alt: boolean
}): ZoomAction | undefined {
  if ((!input.control && !input.meta) || input.alt) return undefined
  switch (input.key.toLowerCase()) {
    case '+':
    case '=':
    case 'add':
      return 'in'
    case '-':
    case 'subtract':
      return 'out'
    case '0':
      return 'reset'
    default:
      return undefined
  }
}

/**
 * The zoom a window gets once its page has loaded: the default, unless the page already set
 * one of its own (the interface puts back the level it keeps), which then stays.
 */
export function startupZoomFactor(shown: number): number | undefined {
  return shown === 1 ? DEFAULT_ZOOM_FACTOR : undefined
}

export function nextZoomFactor(current: number, action: ZoomAction): number {
  if (action === 'reset') return DEFAULT_ZOOM_FACTOR
  const delta = action === 'in' ? 0.1 : -0.1
  return Math.min(2, Math.max(0.5, Math.round((current + delta) * 10) / 10))
}
