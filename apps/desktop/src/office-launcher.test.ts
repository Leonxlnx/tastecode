import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { powershell } from './office-hold.js'
import { commandParts, isOfficeLauncher, readSigner, type Signer } from './office-launcher.js'
import { officeOpens } from './open-project-file.js'

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'resources',
  'office-signer.ps1',
)
const CVH =
  'C:\\Program Files (x86)\\Common Files\\microsoft shared\\virtualization handler\\cvh.exe'
const SFTDDE = 'C:\\Program Files (x86)\\Microsoft Application Virtualization Client\\sftdde.exe'
const STARTER_WORD = `"${CVH}" "Microsoft Word Starter 2010 9014006604070000" /n "%1"`
const STARTER_EXCEL = `"${SFTDDE}" "Microsoft Excel Starter 2010 9014006604070000" Excel /dde`

const microsoft = (description: string, product: string): Signer => ({
  status: 'Valid',
  subject: 'CN=Microsoft Corporation, OU=MOPR, O=Microsoft Corporation, L=Redmond, C=US',
  issuer: 'CN=Microsoft Code Signing PCA, O=Microsoft Corporation, L=Redmond, C=US',
  description,
  product,
})
const handler = microsoft('Microsoft Office Client Virtualization Handler', 'Microsoft Office 2010')
const appV = microsoft(
  'Microsoft Application Virtualization DDE Launcher',
  'Microsoft Application Virtualization',
)

describe('isOfficeLauncher', () => {
  it('reads the program and its first argument', () => {
    expect(commandParts(STARTER_WORD)).toEqual({
      program: CVH,
      first: 'Microsoft Word Starter 2010 9014006604070000',
    })
    expect(commandParts('C:\\x\\a.exe Word')).toEqual({ program: 'C:\\x\\a.exe', first: 'Word' })
  })

  it("accepts a valid Microsoft signature on Office's launcher, for the type's own program", () => {
    expect(isOfficeLauncher('.docx', STARTER_WORD, handler)).toBe(true)
    expect(isOfficeLauncher('.xlsx', STARTER_EXCEL, appV)).toBe(true)
    // The launcher must start the type's own program.
    expect(isOfficeLauncher('.xlsx', STARTER_WORD, handler)).toBe(false)
    expect(isOfficeLauncher('.docx', `"${CVH}" "Some Other Suite" /n "%1"`, handler)).toBe(false)
  })

  it('refuses an unsigned, invalid or otherwise-signed look-alike, and a non-Office program', () => {
    expect(isOfficeLauncher('.docx', STARTER_WORD, { ...handler, status: 'NotSigned' })).toBe(false)
    expect(isOfficeLauncher('.docx', STARTER_WORD, { ...handler, status: 'HashMismatch' })).toBe(
      false,
    )
    expect(
      isOfficeLauncher('.docx', STARTER_WORD, {
        ...handler,
        subject: 'CN=Microsoft Corporation, O=Someone Else',
        issuer: 'CN=Someone Else CA, O=Someone Else',
      }),
    ).toBe(false)
    expect(
      isOfficeLauncher('.docx', STARTER_WORD, microsoft('Windows PowerShell', 'Microsoft Windows')),
    ).toBe(false)
    expect(isOfficeLauncher('.docx', STARTER_WORD, null)).toBe(false)
    expect(isOfficeLauncher('.odt', STARTER_WORD, handler)).toBe(false)
  })
})

// Real signatures on this machine, read through the helper; no Office app is started.
describe.runIf(process.platform === 'win32')('readSigner on this machine', () => {
  it("reads Windows PowerShell's own signature, which is Microsoft's but not Office", async () => {
    const signer = await readSigner(powershell(), script)
    expect(signer?.status).toBe('Valid')
    expect(isOfficeLauncher('.docx', `"${powershell()}" "Microsoft Word"`, signer)).toBe(false)
  }, 30000)

  it('refuses a planted unsigned look-alike under the launcher name', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'office-launcher-'))
    const fake = path.join(dir, 'cvh.exe')
    await writeFile(fake, 'MZ not a real program')
    const signer = await readSigner(fake, script)
    expect(signer?.status).not.toBe('Valid')
    const read = registry(`"${fake}" "Microsoft Word Starter 2010 9014006604070000" /n "%1"`)
    await expect(
      officeOpens('.docx', read, (program) => readSigner(program, script)),
    ).resolves.toBe(false)
  }, 30000)

  it('gives nothing for a program that is not there', async () => {
    await expect(readSigner('C:\\no\\such\\cvh.exe', script)).resolves.toBeNull()
  }, 30000)

  // Office Starter 2010 is installed on the machine this was written on; elsewhere this is skipped.
  it.runIf(existsSync(CVH) && existsSync(SFTDDE))(
    'accepts the real Office Starter launchers: Word through cvh.exe, Excel through sftdde.exe',
    async () => {
      const signer = (program: string) => readSigner(program, script)
      await expect(officeOpens('.docx', registry(STARTER_WORD), signer)).resolves.toBe(true)
      await expect(
        officeOpens('.xlsx', registry(STARTER_EXCEL, 'Excel.Sheet.12', '.xlsx'), signer),
      ).resolves.toBe(true)
    },
    60000,
  )
})

/** A registry where the type's class is Office's and its open command is `command`. */
function registry(command: string, progId = 'Word.Document.12', extension = '.docx') {
  return async (key: string, value: string | null) =>
    key === `HKCR\\${extension}` && value === null
      ? progId
      : key === `HKCR\\${progId}\\shell\\open\\command` && value === null
        ? command
        : null
}
