/** A table in an answer, scrolling sideways inside itself when it's wider, with Copy at its
    corner under the pointer. Styles: chat.css. */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { glideColumns } from './columns'
import { CopyPill } from './CopyPill'
import type { Direction } from './direction'
import { tabbed, type Align } from './table'

/** Whether a cell of a column set from the right is short enough to be a figure with its unit. */
const isFigure = (cell: string | undefined, align: Align) =>
  (align === 'end' && !!cell && cell.length <= 20) || undefined

/** `draw`: a cell's text as the answer draws its words. */
export function MarkdownTable({
  head,
  rows,
  align,
  dir,
  draw,
}: {
  head: readonly string[]
  rows: readonly (readonly string[])[]
  align: readonly Align[]
  /** The way it reads, where that is not from the left: its first column is the right one. */
  dir?: Direction | undefined
  draw: (text: string) => ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const columns = head.length
  useLayoutEffect(() => (box.current ? glideColumns(box.current) : undefined), [columns])
  return (
    <div className="yl-md__sheet" dir={dir}>
      <div className="yl-md__table" ref={box}>
        <table>
          <thead>
            <tr>
              {head.map((cell, at) => (
                <th key={at} data-align={align[at]}>
                  {draw(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {head.map((_, at) => (
                  <td key={at} data-align={align[at]} data-short={isFigure(row[at], align[at])}>
                    {draw(row[at] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="yl-md__sheet-end">
        <CopyPill label="Copy table" text={() => tabbed(head, rows)} />
      </span>
    </div>
  )
}
