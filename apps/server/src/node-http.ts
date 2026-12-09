/**
 * `node:http`'s `createServer`, loaded through `require`. An ES import of
 * `node:http` reads every one of its exports to build the module's ES facade,
 * and three of them (`WebSocket`, `CloseEvent`, `MessageEvent`) are getters
 * that load Node's bundled undici: 30-70 ms before the server could listen,
 * for classes it never uses. Import the types from `node:http` with
 * `import type`, and `createServer` from here.
 */
import type * as Http from 'node:http'
import { createRequire } from 'node:module'

const http = createRequire(import.meta.url)('node:http') as typeof Http

export const createServer: typeof Http.createServer = http.createServer
