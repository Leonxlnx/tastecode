/**
 * The in-memory demo server (from the classic client's sandbox) as a transport: seeded projects and chats, and
 * a scripted agent that answers a message as the real server would push it. Loaded only by a
 * build that asks for it (`VITE_ENGINE_TRANSPORT=demo`), to try the engine with no server.
 */
import { DemoTransport } from '../lib/demo/demo-transport.js'
import type { Transport } from './dev'

export const demoTransport = (): Transport => new DemoTransport()
