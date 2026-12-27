/**
 * The first start in a small window of its own, on the glass the desktop shell pours under it
 * (apps/desktop/src/setup-window.ts). Its page is see-through; the main window waits hidden and takes
 * over what is chosen here. Once it is through, the shell grows this window into that one.
 */
import { useEffect } from 'react'
import '../../styles/new-design.css'
import { PRODUCT_NAME } from '../../product'
import { shellBridge } from '../../shell'
import { Onboarding } from './Onboarding'

export function SetupWindow() {
  useEffect(() => {
    document.title = PRODUCT_NAME
  }, [])
  return (
    <div className="nd f-onboard-window">
      <Onboarding own onGone={() => shellBridge()?.finishSetup?.()} />
    </div>
  )
}
