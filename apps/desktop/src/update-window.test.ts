import { describe, expect, it } from 'vitest'
import {
  applyUpdateWindowStateScript,
  buildUpdateWindowHtml,
  centerUpdateWindowBounds,
  parseUpdateWindowState,
  updateWindowStateFromAppUpdate,
  updateWindowTitle,
} from './update-window.js'
import { PRODUCT_NAME } from '@harness/contracts/product'

describe('update-window helpers', () => {
  it('formats the native window title with or without a version', () => {
    expect(updateWindowTitle('0.5.2')).toBe(`Updating ${PRODUCT_NAME} (0.5.2)`)
    expect(updateWindowTitle(' 1.2.3 ')).toBe(`Updating ${PRODUCT_NAME} (1.2.3)`)
    expect(updateWindowTitle(undefined)).toBe(`Updating ${PRODUCT_NAME}`)
    expect(updateWindowTitle('')).toBe(`Updating ${PRODUCT_NAME}`)
  })

  it('validates and clamps renderer-supplied update window states', () => {
    expect(parseUpdateWindowState(null)).toBeNull()
    expect(
      parseUpdateWindowState({
        version: '0.5.2',
        status: `Restarting ${PRODUCT_NAME}…`,
        progress: 82.4,
      }),
    ).toEqual({
      version: '0.5.2',
      status: `Restarting ${PRODUCT_NAME}…`,
      progress: 82,
    })
    expect(parseUpdateWindowState({ status: 'Downloading…', progress: 140 })).toEqual({
      status: 'Downloading…',
      progress: 100,
    })
    expect(parseUpdateWindowState({ status: 'Downloading…', progress: -12 })).toEqual({
      status: 'Downloading…',
      progress: 0,
    })
    expect(parseUpdateWindowState({ status: '   ' })).toBeUndefined()
    expect(parseUpdateWindowState({ status: 'ok', progress: Number.NaN })).toBeUndefined()
    expect(parseUpdateWindowState({ status: 'x'.repeat(200) })).toBeUndefined()
    expect(parseUpdateWindowState({ status: 'ok', version: 'v'.repeat(100) })).toBeUndefined()
    expect(parseUpdateWindowState('invalid')).toBeUndefined()
  })

  it('maps updater states into unified progress steps', () => {
    expect(updateWindowStateFromAppUpdate({ status: 'checking', currentVersion: '0.5.1' })).toEqual(
      { status: 'Checking for updates…' },
    )

    expect(
      updateWindowStateFromAppUpdate({
        status: 'downloading',
        currentVersion: '0.5.1',
        version: '0.5.2',
        progress: 0,
      }),
    ).toEqual({ version: '0.5.2', status: 'Downloading update…', progress: 4 })

    expect(
      updateWindowStateFromAppUpdate({
        status: 'downloading',
        currentVersion: '0.5.1',
        version: '0.5.2',
        progress: 50,
      }),
    ).toEqual({ version: '0.5.2', status: 'Downloading update…', progress: 35 })

    expect(
      updateWindowStateFromAppUpdate({
        status: 'preparing',
        currentVersion: '0.5.1',
        version: '0.5.2',
      }),
    ).toEqual({ version: '0.5.2', status: 'Preparing update…', progress: 76 })

    expect(
      updateWindowStateFromAppUpdate({
        status: 'ready',
        currentVersion: '0.5.1',
        version: '0.5.2',
      }),
    ).toBeNull()
    expect(updateWindowStateFromAppUpdate({ status: 'idle', currentVersion: '0.5.1' })).toBeNull()
  })

  it('centers the updater window over the anchor window and clamps to the work area', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 }
    expect(
      centerUpdateWindowBounds(
        { width: 400, height: 124 },
        { x: 100, y: 100, width: 1000, height: 700 },
        workArea,
      ),
    ).toEqual({ x: 400, y: 388 })

    expect(centerUpdateWindowBounds({ width: 400, height: 124 }, undefined, workArea)).toEqual({
      x: 520,
      y: 401,
    })

    // Clamps inside workArea if the anchor window sits partially off-screen.
    expect(
      centerUpdateWindowBounds(
        { width: 400, height: 124 },
        { x: -300, y: -100, width: 400, height: 200 },
        workArea,
      ),
    ).toEqual({ x: 0, y: 25 })
  })

  it('renders strict-CSP self-contained markup with escaped text and no inline script', () => {
    const html = buildUpdateWindowHtml({
      platform: 'darwin',
      theme: 'dark',
      iconDataUrl: 'data:image/png;base64,AAAA',
      initial: { version: '0.5.2<script>', status: `Restarting ${PRODUCT_NAME}…`, progress: 82 },
    })
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'; img-src data:;")
    expect(html).not.toContain('<script')
    expect(html).toContain(`Updating ${PRODUCT_NAME} (0.5.2&lt;script&gt;)`)
    expect(html).toContain('data-platform="darwin"')
    expect(html).toContain('data-indeterminate="false"')
    expect(html).toContain('width:82%')
  })

  it('generates DOM update scripts that write textContent and never innerHTML', () => {
    const script = applyUpdateWindowStateScript(
      { version: '0.5.2', status: `Restarting ${PRODUCT_NAME}…`, progress: 82 },
      'dark',
    )
    expect(script).toContain(`titleEl.textContent = "Updating ${PRODUCT_NAME} (0.5.2)"`)
    expect(script).toContain(`statusEl.textContent = "Restarting ${PRODUCT_NAME}…"`)
    expect(script).toContain('fillEl.style.width = "82%"')
    expect(script).not.toContain('innerHTML')
  })
})
