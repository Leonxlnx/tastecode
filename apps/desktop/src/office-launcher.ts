import path from 'node:path'
import { spawnCli } from '@harness/proc'
import { powershell } from './office-hold.js'

/**
 * An Office that starts through a launcher (open-project-file.ts `officeOpens`).
 *
 * Office Starter 2010 and other virtualized Office installs register a launcher as the open
 * command instead of WINWORD.EXE: `cvh.exe` (Microsoft Office Client Virtualization Handler) or
 * `sftdde.exe` (Microsoft Application Virtualization DDE Launcher), followed by the package's
 * name, such as "Microsoft Word Starter 2010 ...". Such a launcher counts as Office only when:
 * - its Authenticode signature is Valid (Windows checked the chain to a trusted root), the
 *   signer's subject has O=Microsoft Corporation and the issuer names Microsoft;
 * - its file description or product name names Microsoft Office, or its product name is
 *   Microsoft Application Virtualization (that launcher starts whatever package it is told to);
 * - and the command's first argument names the type's own program: Microsoft Word for .docx,
 *   Microsoft Excel for .xlsx, Microsoft PowerPoint for .pptx.
 * A look-alike under the same name, unsigned or signed by anyone else, is not Office.
 */
export type Signer = {
  status: string
  subject: string
  issuer: string
  description: string
  product: string
}

const APP = {
  '.docx': /^Microsoft Word\b/i,
  '.xlsx': /^Microsoft Excel\b/i,
  '.pptx': /^Microsoft PowerPoint\b/i,
} satisfies Record<string, RegExp>

/** The program and the first argument of an open command, environment names expanded. */
export function commandParts(command: string): { program: string; first: string } | null {
  const found = /^\s*(?:"([^"]+)"|(\S+))\s*(?:"([^"]*)"|(\S+))?/.exec(command)
  const program = found?.[1] ?? found?.[2]
  if (!program) return null
  const expand = (value: string) =>
    value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole)
  return { program: expand(program), first: found?.[3] ?? found?.[4] ?? '' }
}

/** Whether a signed launcher and its command are Microsoft Office's own for this type. */
export function isOfficeLauncher(extension: string, command: string, signer: Signer | null) {
  const key = extension.toLowerCase()
  const app = Object.hasOwn(APP, key) ? APP[key as keyof typeof APP] : null
  const parts = commandParts(command)
  if (!app || !parts || !signer) return false
  const microsoft =
    signer.status === 'Valid' &&
    /(?:^|,\s*)O=Microsoft Corporation(?:,|$)/.test(signer.subject) &&
    /(?:^|,\s*)O=Microsoft Corporation(?:,|$)/.test(signer.issuer)
  const office =
    /\bMicrosoft Office\b/i.test(signer.description) ||
    /\bMicrosoft Office\b/i.test(signer.product) ||
    signer.product.trim() === 'Microsoft Application Virtualization'
  return microsoft && office && app.test(parts.first.trim())
}

/** Reads a program's signer through `resources/office-signer.ps1`, or null (missing, any error). */
export function readSigner(program: string, script: string): Promise<Signer | null> {
  return new Promise((resolve) => {
    if (!path.isAbsolute(program)) {
      resolve(null)
      return
    }
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(powershell(), [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        program,
      ])
    } catch {
      resolve(null)
      return
    }
    let out = ''
    const timer = setTimeout(() => child.kill(), 15000)
    child.stdin.end()
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => (out += chunk))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return resolve(null)
      try {
        const value = JSON.parse(out.trim()) as Partial<Signer>
        const text = (key: keyof Signer) => (typeof value[key] === 'string' ? value[key] : '')
        resolve({
          status: text('status'),
          subject: text('subject'),
          issuer: text('issuer'),
          description: text('description'),
          product: text('product'),
        })
      } catch {
        resolve(null)
      }
    })
  })
}
