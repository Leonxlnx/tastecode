const platform = window.yolren?.platform ?? (navigator.userAgent.includes('Mac') ? 'darwin' : 'web')
export const MAC = platform === 'darwin'
export const WINDOWS = platform === 'win32'

export const REVEAL = MAC
  ? 'Reveal in Finder'
  : WINDOWS
    ? 'Reveal in File Explorer'
    : 'Show in folder'

export const SHOW_IN = MAC ? 'Show in Finder' : WINDOWS ? 'Show in File Explorer' : 'Show in folder'

export const TRASH = WINDOWS ? 'Recycle Bin' : 'Trash'

export const TRASH_KEYS = MAC ? '⌘⌫' : 'Delete'
