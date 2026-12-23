/**
 * A file's own line breaks in the editor. The document holds every line break the same way, as
 * CodeMirror does; what each one is in the file is kept beside it, so a save writes a CRLF file
 * as CRLF, and one with mixed line breaks with each line's own.
 *
 * Not `EditorState.lineSeparator`: with it, pasted or inserted text that breaks its lines another
 * way stays inside one line, and a file's mixed line breaks are unified by the first save.
 */
import {
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
} from '@codemirror/state'

export type LineEnding = '\n' | '\r\n' | '\r'

/** A line break that isn't the file's usual one, on its place in the document. */
class OddBreak extends RangeValue {
  // It holds its line break alone: text added on either side stays outside, and a line break
  // that is deleted takes it along.
  override startSide = 1
  override endSide = -1
  constructor(readonly ending: LineEnding) {
    super()
  }
  override eq(other: RangeValue) {
    return other instanceof OddBreak && other.ending === this.ending
  }
}

type Endings = { usual: LineEnding; odd: RangeSet<OddBreak> }

const BREAK = /\r\n?|\n/g

export const plainBreaks = (text: string) => text.replace(BREAK, '\n')

export function endingsOf(text: string): Endings {
  const count: Record<LineEnding, number> = { '\n': 0, '\r\n': 0, '\r': 0 }
  for (const [ending] of text.matchAll(BREAK)) count[ending as LineEnding]++
  let usual: LineEnding = '\n'
  if (count['\r\n'] > count[usual]) usual = '\r\n'
  if (count['\r'] > count[usual]) usual = '\r'
  if (count[usual] === count['\n'] + count['\r\n'] + count['\r'])
    return { usual, odd: RangeSet.empty }
  const odd = new RangeSetBuilder<OddBreak>()
  // A CRLF is one character in the document.
  let shorter = 0
  for (const match of text.matchAll(BREAK)) {
    const ending = match[0] as LineEnding
    const at = match.index - shorter
    if (ending !== usual) odd.add(at, at + 1, new OddBreak(ending))
    shorter += ending.length - 1
  }
  return { usual, odd: odd.finish() }
}

export const setEndings = StateEffect.define<Endings>()

export const endings = StateField.define<Endings>({
  create: () => ({ usual: '\n', odd: RangeSet.empty }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setEndings)) return effect.value
    return tr.docChanged && value.odd.size > 0
      ? { ...value, odd: value.odd.map(tr.changes) }
      : value
  },
})

/** The document as it goes to the file. */
export function fileText(state: EditorState): string {
  const { usual, odd } = state.field(endings)
  if (odd.size === 0) return state.doc.sliceString(0, state.doc.length, usual)
  let text = ''
  let at = 0
  odd.between(0, state.doc.length, (from, to, value) => {
    // Typed over: it is no line break any more.
    if (state.doc.sliceString(from, to) !== '\n') return
    text += state.doc.sliceString(at, from, usual) + value.ending
    at = to
  })
  return text + state.doc.sliceString(at, state.doc.length, usual)
}

export const ENDING_WORD: Record<LineEnding, string> = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }
