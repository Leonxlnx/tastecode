/**
 * A hint under a button: its name, and its shortcut if it has one. Shown
 * after a short rest on the button (desktop.css), and hidden from screen
 * readers, which read the button's own label. `end` hangs it from the
 * button's right edge, for buttons by the window's right edge; `above` stands it
 * over the button, for buttons by the window's bottom edge.
 *
 * It draws over everything: it's a manual popover, opened as it mounts and
 * never closed, so it sits in the top layer, above every card and menu and
 * clear of the sidebar's clipped edge, while staying the button's child in
 * the page, so hovering the button still shows it. CSS anchor positioning
 * hangs it from the button.
 */
export function Tip({
  label,
  keys,
  end,
  above,
  wide,
}: {
  label: string
  keys?: string
  end?: boolean
  above?: boolean
  /** Says more than a name: wraps to a few lines. */
  wide?: boolean
}) {
  return (
    <span
      ref={(tip) => {
        if (tip && !tip.matches(':popover-open')) tip.showPopover()
      }}
      popover="manual"
      className={`nd-tip${end ? ' nd-tip--end' : ''}${above ? ' nd-tip--above' : ''}${wide ? ' nd-tip--wide' : ''}`}
      aria-hidden
    >
      {label}
      {keys && <kbd className="nd-tip__keys">{keys}</kbd>}
    </span>
  )
}
