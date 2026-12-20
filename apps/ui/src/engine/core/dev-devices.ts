/**
 * TasteCode's server protocol for its simulators and emulators (`simulator.*` and the
 * `simulator.changed` / `simulator.opened` pushes), as the engine's devices service
 * (`engine/devices`) uses it. With `dev.ts` the only place the devices half reaches into
 * `@harness/contracts`.
 */
export type { SimulatorState } from '@harness/contracts'
