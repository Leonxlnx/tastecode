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
 * - it is signed by Microsoft (`microsoftSigned`);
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
  /** The subject's O= fields as Windows parsed them, joined by | when there are several. */
  organization: string
  /** The thumbprint of the root certificate the signer's chain ends in. */
  root: string
}

/**
 * Microsoft's own code-signing roots, by thumbprint: Microsoft Root Certificate Authority (2001;
 * Office 2010's launchers on this machine end there), Microsoft Root Certificate Authority 2010
 * (Windows PowerShell here ends there) and Microsoft Root Certificate Authority 2011.
 */
const MICROSOFT_ROOTS = new Set([
  'CDD4EEAE6000AC7F40C3802C171E30148030C072',
  '3B1EFD3A66EA28B16697394703A72CA340A05BD5',
  '8F43288AD272F3103B6FB1428485EA3014C0BCFE',
])

/**
 * Signed by Microsoft: the Authenticode status is Valid (Windows checked the signature and the
 * chain), the subject's organization field is exactly Microsoft Corporation (one O=, parsed by
 * Windows, not matched in the text), and the chain ends in one of Microsoft's own roots.
 */
export function microsoftSigned(signer: Signer | null): boolean {
  return (
    !!signer &&
    signer.status === 'Valid' &&
    signer.organization === 'Microsoft Corporation' &&
    MICROSOFT_ROOTS.has(signer.root.trim().toUpperCase())
  )
}

/** The program each type's document is held open by. */
const HOLDER = {
  '.docx': 'winword.exe',
  '.xlsx': 'excel.exe',
  '.pptx': 'powerpnt.exe',
} satisfies Record<string, string>

/** Office Starter's programs, by type: the only names a launcher's descendant may have. */
const LAUNCHED = {
  '.docx': ['winwordc.exe'],
  '.xlsx': ['excelc.exe'],
  '.pptx': [],
} satisfies Record<string, string[]>

/** The regular Office program's name for a type, for the helper to watch (WINWORD.EXE ...). */
export function officeNames(extension: string): string[] {
  const key = extension.toLowerCase()
  return Object.hasOwn(HOLDER, key) ? [HOLDER[key as keyof typeof HOLDER].toUpperCase()] : []
}

/** Office Starter's program names for a type, for the helper to watch (WINWORDC.EXE, EXCELC.EXE). */
export function starterNames(extension: string): string[] {
  const key = extension.toLowerCase()
  return Object.hasOwn(LAUNCHED, key)
    ? LAUNCHED[key as keyof typeof LAUNCHED].map((name) => name.toUpperCase())
    : []
}

/** Whether a holder started by the verified launcher is named as the type's Office program. */
export function isLaunchedOffice(extension: string, program: string): boolean {
  const key = extension.toLowerCase()
  const names: string[] = Object.hasOwn(LAUNCHED, key) ? LAUNCHED[key as keyof typeof LAUNCHED] : []
  return names.includes(path.win32.basename(program).toLowerCase())
}

/**
 * Whether a process that holds the document open is Office's own program for the type: its program
 * file is WINWORD.EXE, EXCEL.EXE or POWERPNT.EXE (virtualized or not) and signed by Microsoft.
 */
export function isOfficeHolder(extension: string, program: string, signer: Signer | null) {
  const key = extension.toLowerCase()
  const want = Object.hasOwn(HOLDER, key) ? HOLDER[key as keyof typeof HOLDER] : null
  return !!want && path.win32.basename(program).toLowerCase() === want && microsoftSigned(signer)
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
  const microsoft = microsoftSigned(signer)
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
          organization: text('organization'),
          root: text('root'),
        })
      } catch {
        resolve(null)
      }
    })
  })
}

/** Office's Click-to-Run launcher, where Office installs it (the Start menu starts Starter with it). */
export function clickToRunLauncher(env: NodeJS.ProcessEnv = process.env): string | null {
  const common = env['CommonProgramFiles(x86)'] ?? env.CommonProgramFiles
  return common
    ? path.win32.join(common, 'microsoft shared', 'Virtualization Handler', 'cvh.exe')
    : null
}

/**
 * Office Starter's Excel registers only a DDE command, `sftdde.exe "Microsoft Excel Starter 2010
 * <version>" Excel /dde`, which takes no file. Its Start menu shortcut starts the same app with
 * `cvh.exe "Microsoft Excel Starter 2010 <version>"`, the form Word Starter registers with the
 * file added (`cvh.exe "<app name>" /n "%1"`). So for such a command the app derives
 * `"<cvh.exe>" "<app name>" "%1"`: the app name is the registered command's first argument exactly
 * as Windows has it (never built from the file), and it must name the type's own program. The
 * caller verifies the derived command like any other (`isOfficeLauncher` on cvh.exe's signature).
 * Anything else: null, and the file is only shown in its folder.
 */
export function starterCommand(
  extension: string,
  command: string,
  launcher: string | null = clickToRunLauncher(),
): string | null {
  const parts = commandParts(command)
  if (!parts || !launcher) return null
  if (path.win32.basename(parts.program).toLowerCase() !== 'sftdde.exe') return null
  if (!/\s\/dde\s*$/i.test(command)) return null
  const key = extension.toLowerCase()
  const app = Object.hasOwn(APP, key) ? APP[key as keyof typeof APP] : null
  const name = parts.first.trim()
  if (!app || !app.test(name) || !/^[\w .-]+$/.test(name)) return null
  return `"${launcher}" "${name}" "%1"`
}
