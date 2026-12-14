/**
 * Compile-time proof that the preload's bridge is the interface's `DesktopBridge`, both ways.
 * Type-checked by tsconfig.host.json (his contracts need Bundler resolution); never bundled.
 */
import type { DesktopBridge } from '@yolren/contracts'
import type { LuneriBridge } from './luneri-bridge'

export const bridgeIsContract = (bridge: LuneriBridge): DesktopBridge => bridge
export const contractIsBridge = (bridge: DesktopBridge): LuneriBridge => bridge
