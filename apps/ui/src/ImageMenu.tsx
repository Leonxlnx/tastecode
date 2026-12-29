import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChoiceMenu } from './ChoiceMenu'
import { copyImage } from './clipboard'
import { CopyIcon } from './icons'

type Source = string | (() => Promise<string | null>)
type Click = Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault' | 'stopPropagation'>

/** On macOS a secondary click can select the image before contextmenu fires. */
export function preventImageSelection(
  e: Pick<MouseEvent, 'button' | 'ctrlKey' | 'preventDefault'>,
) {
  if (e.button === 2 || (e.button === 0 && e.ctrlKey)) e.preventDefault()
}

/** Use the same menu as file links. Keep it outside the trigger so choosing Copy
 * doesn't also open the thumbnail or close the viewer. */
export function useImageMenu() {
  const anchor = useRef<HTMLElement | null>(null)
  const [shown, setShown] = useState<{
    point: { x: number; y: number }
    source: Source | null
  } | null>(null)
  const [failed, setFailed] = useState(false)

  const show = (event: Click, element: HTMLElement, source: Source) => {
    event.preventDefault()
    event.stopPropagation()
    anchor.current = element
    setFailed(false)
    setShown({ point: { x: event.clientX, y: event.clientY }, source })
  }
  const menuOn = (source: Source) => ({
    onMouseDown: preventImageSelection,
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) =>
      show(event, event.currentTarget, source),
  })

  const copy = async () => {
    const source = shown?.source
    const url = typeof source === 'function' ? await source() : source
    if (!url) throw new Error('Image unavailable')
    await copyImage(url)
  }
  const open = !!shown?.source
  const menu = shown && (
    <>
      <ChoiceMenu
        open={open}
        fromKeys={false}
        anchor={anchor}
        point={shown.point}
        label="Image actions"
        width={168}
        choices={[{ id: 'copy', label: 'Copy image', icon: <CopyIcon /> }]}
        value=""
        onPick={() => void copy().catch(() => setFailed(true))}
        onClose={(returnFocus, picked) => {
          setShown((now) => now && { ...now, source: null })
          if (returnFocus || picked) anchor.current?.focus({ preventScroll: true })
        }}
      />
      {failed && <CopyError dismiss={setFailed} />}
    </>
  )
  return { menuOn, show, menu, open }
}

/** Says for a moment that a picture couldn’t be copied. */
export function CopyError({ dismiss }: { dismiss: (failed: boolean) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(false), 2500)
    return () => clearTimeout(timer)
  }, [dismiss])
  return createPortal(
    <div className="yl-dd yl-image-error" role="alert">
      Couldn’t copy image
    </div>,
    document.querySelector('.nd') ?? document.body,
  )
}
