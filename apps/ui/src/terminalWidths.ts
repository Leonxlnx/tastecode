import { Unicode11Addon } from '@xterm/addon-unicode11'
import type { Terminal } from '@xterm/xterm'

/**
 * Emoji take the room of two letters, as shells, terminals and Windows' own console count them.
 * xterm by itself goes by a table from before emoji: one covered the space after it, and a line
 * redrawn by its shell stood askew. Needs `allowProposedApi`, which this is still behind.
 */
export function countWidths(term: Terminal) {
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
}
