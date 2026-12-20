/**
 * Critique, the Browser's button for a look at the page with the taste skill: a picture of the
 * visible page and a short request go into the chat box (features/answers/drafts.ts,
 * handToBox), and the user sends as usual. The skill is named in the words, so every agent
 * gets it the way it gets the bundled skills (its own skill list, or the server's prompt).
 */
import type { ChatPart } from '@yolren/contracts'

/** The bundled taste skill's name (packages/default-skills, folder design-taste-frontend). */
export const TASTE_SKILL = 'design-taste-frontend'

/** The picture's name in the box. */
export const CRITIQUE_PICTURE = 'page.png'

/** A width the page reported is used only when it is a plausible number of CSS pixels. */
export const pageWidth = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 10_000
    ? Math.round(value)
    : undefined

/** What the box says with the picture. The address is the Browser's own, cut to a length. */
export function critiqueRequest(url: string, width?: number): string {
  const where = /^https?:\/\//i.test(url) ? url.slice(0, 2048) : ''
  const shows = where
    ? ` The picture shows ${where}${width ? ` at ${width} px wide` : ''}.`
    : width
      ? ` The picture shows the page at ${width} px wide.`
      : ''
  return `Critique this page with the ${TASTE_SKILL} skill.${shows} Say what looks off, then fix it in the code.`
}

export function critiqueParts(picture: string, url: string, width?: number): ChatPart[] {
  return [
    { image: { name: CRITIQUE_PICTURE, mime: 'image/png', data: picture } },
    { text: ` ${critiqueRequest(url, width)}` },
  ]
}
