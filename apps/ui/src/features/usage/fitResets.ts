/** What a line says is wider than the line. The browser cuts it for a fraction of a pixel already. */
function isCut(line: Element) {
  if (line.scrollWidth > line.clientWidth) return true
  const words = document.createRange()
  words.selectNodeContents(line)
  return words.getBoundingClientRect().width > line.getBoundingClientRect().width + 0.02
}

/**
 * "Resets in 11h 10m" under every ring of a list where all of them have room for it, else
 * "In 11h 10m" under every one (`data-short`, usage.css): one list never mixes the two. A name that
 * would be cut for it goes before it; one that is as long as that anyway doesn't count.
 */
export function fitResets(list: HTMLElement) {
  const names = [...list.querySelectorAll('.f-usage-plan__agent > span, .yl-set__about')]
  delete list.dataset.tight
  list.dataset.short = ''
  fitLimits(list)
  const widths = names.map((name) => name.getBoundingClientRect().width)
  delete list.dataset.short
  const tight =
    [...list.querySelectorAll('.f-ring__words > span + span')].some(isCut) ||
    names.some((name, at) => isCut(name) && name.getBoundingClientRect().width < widths[at]! - 0.02)
  if (tight) list.dataset.short = ''
}

/** An agent or a plan with a very long name takes the room of the limits' own: there it is held
    short (`data-tight`), where that lets a limit be read. */
function fitLimits(list: HTMLElement) {
  const cut = () =>
    [...list.querySelectorAll('.f-ring__words > span:first-child, .f-usage-family')].filter(isCut)
      .length
  const before = cut()
  if (before === 0) return
  list.dataset.tight = ''
  if (cut() >= before) delete list.dataset.tight
}
