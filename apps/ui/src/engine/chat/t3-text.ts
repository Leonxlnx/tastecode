/**
 * A prompt imported from T3 Code, without the marks it keeps in the text for what was attached:
 * `![shot.png](t3-context://v1/image/…)`. The picture is shown with the message, so its mark
 * goes; anything else (a file, another chat) keeps its name.
 */
const MARK = /([^\S\n]?)(!?)\[([^\]\n]*)\]\(t3-context:\/\/v\d+\/([a-z-]+)\/[^)\s]*\)/g

export function withoutT3Marks(text: string): string {
  if (!text.includes('](t3-context://')) return text
  return text
    .replace(MARK, (_mark, space: string, picture: string, name: string, kind: string) =>
      picture || kind === 'image' ? '' : space + name,
    )
    .trim()
}
