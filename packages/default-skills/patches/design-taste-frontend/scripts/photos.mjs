#!/usr/bin/env node
// TasteCode's local patch (packages/default-skills/patches): the bundled skill has no photo library,
// so this command deals, fetches and credits nothing. It says where pictures come from instead.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const real = (file) => {
  let resolved = file
  try {
    resolved = realpathSync(file)
  } catch {
    // keep the path as given
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
const runDirectly =
  !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))

/**
 * start.mjs imports this to ask whether the library holds a frame that may open a page of a
 * trade. Without a library none can, so the plan deals the hero from those that need no photograph.
 */
export function leadsFor() {
  return 0
}

if (runDirectly) {
  console.error(
    [
      'photos: Syntax ships this skill without a photo library, and nothing is fetched from stock.',
      "Use the pictures the brief and the user supply. In Design mode, Syntax's Asset phase provides them.",
      "A section with no picture yet keeps its frame as a named slot for the client's file",
      '(references/sections-library.md, client-slots), and the report lists it.',
    ].join('\n'),
  )
  process.exitCode = 1
}
