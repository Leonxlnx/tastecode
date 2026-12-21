/**
 * Whether this window draws in software (the GPU is off, blocklisted or crashed: remote
 * desktops, virtual machines, some laptops). The page then sets `data-render="soft"` on the
 * root, and styles that are free on a GPU but redraw large areas in software step aside
 * (styles/chat.css: the chat's bottom fade, a mask that made every scroll step of a streaming
 * answer repaint the whole column: 300 to 700 late frames in a 26 s answer, against 26 to 160
 * without it; with the GPU on, both are clean).
 *
 * The probe asks for a WebGL context that must not have a major performance caveat: none
 * comes back when drawing would be in software. It runs once, after the first paint, and the
 * context is given back at once.
 */
export function softRendering(make = () => document.createElement('canvas')): boolean {
  try {
    const gl = make().getContext('webgl', { failIfMajorPerformanceCaveat: true })
    if (!gl) return true
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return false
  } catch {
    return true
  }
}

/** Marks the root after the first paint (the probe costs a few milliseconds). */
export function startRenderMark(root: HTMLElement = document.documentElement) {
  const mark = () => {
    if (softRendering()) root.dataset['render'] = 'soft'
  }
  if (typeof requestIdleCallback === 'function') requestIdleCallback(mark, { timeout: 2000 })
  else window.setTimeout(mark, 500)
}
