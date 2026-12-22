import type { HomeEntry } from './data'
import { lineOf, Mark, nameOf } from './entry'
import { onListKey } from './keys'
import { Rename } from './Rename'

/**
 * Quiet's list: the same chats, one plain row each, over the chat box and as wide as it. The first
 * is on top, as in any list; Arrow Up from the box comes to the last row, the one right over it.
 */
export function QuietList({
  entries,
  renaming,
  onRename,
  onPick,
  onMenu,
}: {
  entries: readonly HomeEntry[] | null
  renaming: string | null
  onRename: (id: string, title: string | null) => void
  onPick: (entry: HomeEntry, title: HTMLElement | null, another: boolean) => void
  onMenu: (
    entry: Extract<HomeEntry, { kind: 'chat' }>,
    button: HTMLElement,
    point: { x: number; y: number } | null,
  ) => void
}) {
  if (!entries?.length) return null
  return (
    <ul className="f-home__quiet" onKeyDown={(e) => onListKey(e, -1)}>
      {entries.map((entry, i) => (
        <li key={entry.id}>
          <button
            type="button"
            className="f-home__row"
            data-home-item=""
            data-chat={entry.kind === 'chat' ? entry.id : undefined}
            data-nearest={i === entries.length - 1 || undefined}
            aria-label={nameOf(entry)}
            aria-description={lineOf(entry)}
            onClick={(e) =>
              onPick(
                entry,
                e.currentTarget.querySelector<HTMLElement>('.f-home__name'),
                e.ctrlKey || e.metaKey,
              )
            }
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault()
            }}
            onAuxClick={(e) => {
              if (e.button === 1) onPick(entry, null, true)
            }}
            onContextMenu={(e) => {
              if (entry.kind !== 'chat') return
              e.preventDefault()
              onMenu(entry, e.currentTarget, e.button === 2 ? { x: e.clientX, y: e.clientY } : null)
            }}
          >
            <span className="f-home__name" data-naming={entry.id === renaming || undefined}>
              {entry.title}
            </span>
            {entry.kind === 'chat' ? (
              <>
                <Mark reason={entry.reason} agent={entry.chat.agent} />
                <span className="f-home__when">{entry.age}</span>
              </>
            ) : (
              <span className="f-home__when">{entry.line}</span>
            )}
          </button>
          {entry.id === renaming && (
            <Rename title={entry.title} onDone={(title) => onRename(entry.id, title)} />
          )}
        </li>
      ))}
    </ul>
  )
}
