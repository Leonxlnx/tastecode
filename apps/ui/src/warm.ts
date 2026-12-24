import logo from './assets/logo.png'

const WARM_AFTER_MS = 600
const WARM_FOR_MS = 1600

const make = (tag: string, className: string, style = '', text = '') => {
  const el = document.createElement(tag)
  el.className = className
  if (style) el.style.cssText = style
  if (text) el.textContent = text
  return el
}

export function warmShaders() {
  const show = () => {
    const nd = document.querySelector('.nd')
    if (!nd) {
      window.setTimeout(show, 300)
      return
    }
    const sheet = make(
      'div',
      'yl-dd',
      'left:40%;top:40%;width:216px;opacity:0.01;pointer-events:none',
    )
    sheet.inert = true
    sheet.dataset['warm'] = ''
    sheet.setAttribute('aria-hidden', 'true')
    const card = make('div', 'yl-dd__card')
    const row = make('div', 'yl-dd__item')
    const icon = make('span', 'yl-dd__icon')
    icon.append(make('span', 'yl-logo', `mask-image:url(${logo});-webkit-mask-image:url(${logo})`))
    row.append(
      icon,
      make('span', 'yl-dd__label', '', 'Warm'),
      make('kbd', 'yl-dd__key', '', '⌘'),
      make('span', 'yl-dd__avatar', `background-image:url(${logo})`),
      // ↵ isn't in the system font: its fallback font loads here, not in the first menu showing it.
      make('kbd', 'yl-dd__key', 'position:absolute;visibility:hidden', '↵'),
    )
    card.append(make('div', 'yl-dd__hl', 'opacity:1;height:28px'), row)
    const tray = make('div', 'yl-dd__tray')
    const trayRow = make('div', 'yl-dd__item')
    trayRow.append(make('span', 'yl-dd__label', '', 'Warm'))
    tray.append(trayRow)
    sheet.append(card, tray)
    nd.append(sheet)
    window.setTimeout(() => sheet.remove(), WARM_FOR_MS)
  }
  window.setTimeout(show, WARM_AFTER_MS)
}
