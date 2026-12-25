/** A table in an answer, scrolling sideways inside itself when it's wider, with Copy at its
    corner under the pointer. Styles: chat.css. */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { glideColumns } from './columns'
import { CopyPill } from './CopyPill'
import { tabbed, type Align } from './table'

/** `draw`: a cell's text as the answer draws its words. */
export function MarkdownTable({
  head,
  rows,
  align,
  draw,
}: {
  head: readonly string[]
  rows: readonly (readonly string[])[]
  align: readonly Align[]
  draw: (text: string) => ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const columns = head.length
  useLayoutEffect(() => (box.current ? glideColumns(box.current) : undefined), [columns])
  return (
    <div className="yl-md__sheet">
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
                  <td key={at} data-align={align[at]}>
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
