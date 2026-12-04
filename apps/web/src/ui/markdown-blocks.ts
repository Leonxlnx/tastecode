import { parseMarkdownIntoBlocks } from 'streamdown'

/**
 * Each block is parsed on its own, so `[text][ref]` would never see a `[ref]: url`
 * in another block. Like Streamdown's own footnote handling, such a text stays one
 * block; everything else keeps per-block rendering and the large-fence fast path.
 */
const REFERENCE_DEFINITION = /^[ \t]{0,3}(?:>[ \t]*)*\[[^\]\r\n]+\]:/m
/** A definition whose label holds an escaped bracket, as in `[a\]b]:`. */
const ESCAPED_DEFINITION = /^[ \t]{0,3}(?:>[ \t]*)*\[(?:\\.|[^\\\]\r\n])+\]:/
const ESCAPED_DEFINITION_ANYWHERE = new RegExp(ESCAPED_DEFINITION.source, 'm')
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const LINES = /\r\n?|\n/

/**
 * Whether the text defines a link reference. One with an escaped label counts
 * only outside fenced code: a fenced example of one must leave the reply in
 * blocks, so a large fence keeps its own block. The rare text that has one
 * at all is walked line by line.
 */
function hasReferenceDefinition(markdown: string): boolean {
  if (REFERENCE_DEFINITION.test(markdown)) return true
  if (!ESCAPED_DEFINITION_ANYWHERE.test(markdown)) return false
  let fence: string | undefined
  for (const line of markdown.split(LINES)) {
    const marker = FENCE_LINE.exec(line)
    if (fence !== undefined) {
      const closes =
        marker !== null &&
        marker[1]![0] === fence[0] &&
        marker[1]!.length >= fence.length &&
        marker[2]!.trim() === ''
      if (closes) fence = undefined
    } else if (marker && !(marker[1]![0] === '`' && marker[2]!.includes('`'))) {
      fence = marker[1]
    } else if (ESCAPED_DEFINITION.test(line)) {
      return true
    }
  }
  return false
}
/** Streamdown keeps a text that has footnote references or definitions as one block. */
const FOOTNOTE = /\[\^[\w-]{1,200}\]/
const LINE_BREAK = /\r\n?/g
const BLANK = /^\s*$/
/**
 * Blank space that ends a paragraph for marked. A line of spaces does; a line
 * holding a tab does not, as the next line of text continues the paragraph
 * through it, so such a block cannot tell where a growing text is final.
 */
const SEPARATOR = /^[ \n]*$/
const ENDS_WITH_BLANK_LINE = /\n *\n$/
const LIST_START = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|\n|$)/
/** A paragraph of nothing but images, one or several, on one line or on following lines. */
const IMAGE = String.raw`!\[[^\]\n]*\]\([^)\n]*\)`
const IMAGE_PARAGRAPH = new RegExp(String.raw`^ {0,3}${IMAGE}(?:\s*${IMAGE})*\s*$`)
/** A block that is, or may still grow into, an image paragraph. */
const IMAGE_START = /^ {0,3}!/

export type BlockSplitter = (markdown: string) => string[]

/** The blocks Streamdown renders for a completed text (see hasReferenceDefinition). */
export function completedBlocks(markdown: string): string[] {
  return hasReferenceDefinition(markdown)
    ? [markdown]
    : joinImageRuns(parseMarkdownIntoBlocks(markdown))
}

/**
 * Image paragraphs with only blank lines between them become one block, so a
 * reply's pictures can be laid out together (groupImageParagraphs in
 * CompletedMarkdown). The blocks still add up to the text.
 */
function joinImageRuns(blocks: string[]): string[] {
  let joined: string[] | undefined
  let run = -1
  for (const [index, block] of blocks.entries()) {
    const image = IMAGE_PARAGRAPH.test(block)
    if (image && run >= 0) {
      joined ??= blocks.slice(0, index)
      joined[run] += joined.splice(run + 1).join('') + block
      continue
    }
    joined?.push(block)
    if (image) run = (joined?.length ?? index + 1) - 1
    else if (!BLANK.test(block)) run = -1
  }
  return joined ?? blocks
}

/**
 * The first block that more text can still change. The last block that is not
 * blank space can grow (a list item, a table row, a paragraph that becomes a
 * heading), and a blank line after it still belongs to it. Two kinds of block
 * above it stay open with it:
 * - a block right above it, with no blank line between them: a table, heading
 *   or fence that interrupted a paragraph turns back into lines of that
 *   paragraph when its next character makes it invalid;
 * - a list above blank lines: the open block can become its next item;
 * - images above blank lines, when the open block starts like an image: it
 *   can join them (joinImageRuns).
 * Everything before the first open block is final.
 */
function firstOpenBlock(blocks: readonly string[]): number {
  let open = blocks.length - 1
  while (open > 0 && SEPARATOR.test(blocks[open]!)) open -= 1
  for (;;) {
    while (
      open > 0 &&
      !SEPARATOR.test(blocks[open - 1]!) &&
      !ENDS_WITH_BLANK_LINE.test(blocks[open - 1]!)
    )
      open -= 1
    let above = open - 1
    while (above > 0 && SEPARATOR.test(blocks[above]!)) above -= 1
    if (above < 0) break
    // The image grouper joins across any block it takes as blank (joinImageRuns).
    let image = open - 1
    while (image > 0 && BLANK.test(blocks[image]!)) image -= 1
    let next = open
    if (above < open - 1 && LIST_START.test(blocks[above]!)) next = above
    if (image < open - 1 && IMAGE_START.test(blocks[open]!) && IMAGE_PARAGRAPH.test(blocks[image]!))
      next = Math.min(next, image)
    if (next === open) break
    open = next
  }
  return Math.max(open, 0)
}

/**
 * Splits text into the same blocks as completedBlocks, remembering the last
 * text. When the next text extends it, only its tail is lexed again, from the
 * first block that the new text can change. A whole-text split runs one marked
 * lexer pass over the reply (about 20 ms for 5 KB in a production build); this
 * one costs what the tail costs.
 *
 * Blocks are marked's top-level token sources, which add up to the text with
 * its line breaks normalized. Where they do not, the next call splits it all.
 */
export function createBlockSplitter(split: BlockSplitter = completedBlocks): BlockSplitter {
  let last: { text: string; blocks: string[]; starts: number[] } | undefined
  return (markdown) => {
    if (hasReferenceDefinition(markdown) || FOOTNOTE.test(markdown)) {
      last = undefined
      return split(markdown)
    }
    // marked normalizes line breaks before it lexes; offsets count them that way.
    const text = markdown.includes('\r') ? markdown.replace(LINE_BREAK, '\n') : markdown
    if (last?.text === text) return last.blocks
    const keep = last && text.startsWith(last.text) ? firstOpenBlock(last.blocks) : 0
    const from = keep > 0 ? last!.starts[keep]! : 0
    const blocks = keep > 0 ? last!.blocks.slice(0, keep) : []
    const starts = keep > 0 ? last!.starts.slice(0, keep) : []
    let offset = from
    for (const block of split(from > 0 ? text.slice(from) : text)) {
      blocks.push(block)
      starts.push(offset)
      offset += block.length
    }
    last = offset === text.length ? { text, blocks, starts } : undefined
    return blocks
  }
}

/** How many leading blocks are final while the text may still grow. */
export function closedBlockCount(blocks: readonly string[]): number {
  return firstOpenBlock(blocks)
}
