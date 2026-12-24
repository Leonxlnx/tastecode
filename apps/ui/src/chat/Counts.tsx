/** How many lines came and went, in the two colours a diff has. */
export function Counts({ file }: { file: { added: number; removed: number } }) {
  return (
    <span className="yl-th__counts">
      {file.added > 0 && <span className="yl-plus">+{file.added}</span>}
      {file.removed > 0 && <span className="yl-minus">−{file.removed}</span>}
    </span>
  )
}
