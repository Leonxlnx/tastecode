import { useEffect, useRef, useState } from 'react'
import { canBrowseHere } from './browse'
import { ChoiceMenu } from './ChoiceMenu'
import { BrowserIcon, CopyIcon, ExternalIcon } from './icons'
import { browserName, isWebLink, openLink, useLinks } from './links'

const MORE_ICON = 18

const shortUrl = (url: string) => {
  const bare = url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  return bare.length > 44 ? `${bare.slice(0, 43)}…` : bare
}

export function LinkMenu() {
  const [menu, setMenu] = useState<{ url: string; x: number; y: number; tab: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLElement | null>(null)
  const links = useLinks()

  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      if (!(e.target instanceof Element)) return
      const link = e.target.closest<HTMLElement>('[data-link]')
      const url = link?.dataset['link']
      if (!link || !url || !isWebLink(url)) return
      e.preventDefault()
      anchor.current = link
      setMenu({ url, x: e.clientX, y: e.clientY, tab: canBrowseHere() })
      setOpen(true)
    }
    document.addEventListener('contextmenu', onMenu)
    return () => document.removeEventListener('contextmenu', onMenu)
  }, [])

  const url = menu?.url ?? ''
  const choices = [
    ...(menu?.tab
      ? [{ id: 'tab', label: 'Open in browser tab', icon: <BrowserIcon size={16} /> }]
      : []),
    { id: 'app', label: `Open in ${browserName(links)}`, icon: <ExternalIcon size={16} /> },
  ]

  return (
    <ChoiceMenu
      open={open}
      fromKeys={false}
      anchor={anchor}
      label="Link"
      width={256}
      iconMid={MORE_ICON}
      point={menu ? { x: menu.x, y: menu.y } : null}
      heading={shortUrl(url)}
      choices={choices}
      value=""
      actions={[
        {
          id: 'copy',
          label: 'Copy link',
          icon: <CopyIcon size={16} />,
          onSelect: () => {
            void navigator.clipboard.writeText(url)
            setOpen(false)
          },
        },
      ]}
      onPick={(id) => {
        setOpen(false)
        openLink(url, id === 'tab' ? 'tab' : 'app')
      }}
      onClose={() => setOpen(false)}
    />
  )
}
