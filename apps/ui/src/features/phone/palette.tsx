import { PlusIcon } from '../../icons'
import type { PaletteItem } from '../../Palette'
import { askSettings } from '../../settingsAsk'
import { pairPhone, usePhone } from './phone'

/** Only watch availability while the palette is open. A second press should
    reveal a code already on screen without invalidating it. */
export function usePhoneActions(): PaletteItem[] {
  const phone = usePhone()
  if (!phone.available) return []
  return [
    {
      id: 'pair-phone',
      group: 'Actions',
      label: 'Pair a phone',
      icon: <PlusIcon />,
      run: () => {
        askSettings('phone')
        if (!phone.pairing && !phone.busy) pairPhone()
      },
    },
  ]
}
