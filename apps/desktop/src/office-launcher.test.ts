import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { powershell } from './office-hold.js'
import {
  commandParts,
  isLaunchedOffice,
  isOfficeHolder,
  isOfficeLauncher,
  microsoftSigned,
  readSigner,
  starterCommand,
  type Signer,
} from './office-launcher.js'
import { commandWithFile, officeEnvironment, startProgram } from './open-project-file.js'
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
  organization: 'Microsoft Corporation',
  root: 'CDD4EEAE6000AC7F40C3802C171E30148030C072',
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
        organization: 'Someone Else',
        root: '1111111111111111111111111111111111111111',
      }),
    ).toBe(false)
    expect(
      isOfficeLauncher('.docx', STARTER_WORD, microsoft('Windows PowerShell', 'Microsoft Windows')),
    ).toBe(false)
    expect(isOfficeLauncher('.docx', STARTER_WORD, null)).toBe(false)
    // A crafted name: the subject text says Microsoft, the parsed organization does not.
    expect(
      isOfficeLauncher('.docx', STARTER_WORD, {
        ...handler,
        subject: 'CN=x, OU=a\, O=Microsoft Corporation, O=Evil Ltd',
        organization: 'Evil Ltd',
      }),
    ).toBe(false)
    expect(microsoftSigned({ ...handler, organization: 'Microsoft Corporation|Evil Ltd' })).toBe(
      false,
    )
    // Valid, named Microsoft, but the chain ends in someone else's root.
    expect(microsoftSigned({ ...handler, root: '0000000000000000000000000000000000000000' })).toBe(
      false,
    )
    expect(microsoftSigned(handler)).toBe(true)
    expect(microsoftSigned({ ...handler, root: '3b1efd3a66ea28b16697394703a72ca340a05bd5' })).toBe(
      true,
    )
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

describe('isOfficeHolder', () => {
  it("accepts only the type's own Office program, signed by Microsoft", () => {
    const word = microsoft('Microsoft Word', 'Microsoft Office 2010')
    expect(isOfficeHolder('.docx', 'Q:\\Office\\WINWORD.EXE', word)).toBe(true)
    expect(isOfficeHolder('.xlsx', 'C:\\Office\\EXCEL.EXE', word)).toBe(true)
    expect(isOfficeHolder('.docx', 'C:\\Office\\EXCEL.EXE', word)).toBe(false)
    expect(isOfficeHolder('.docx', 'C:\\x\\winword.exe', { ...word, status: 'NotSigned' })).toBe(
      false,
    )
    expect(isOfficeHolder('.docx', 'C:\\x\\notepad.exe', word)).toBe(false)
    expect(isOfficeHolder('.docx', 'C:\\x\\WINWORD.EXE', null)).toBe(false)
  })
})

describe('commandWithFile', () => {
  it('puts the file in place of %1 and keeps the rest as separate arguments', () => {
    expect(commandWithFile(STARTER_WORD, 'C:\\chat\\plan.docx')).toEqual([
      CVH,
      ['Microsoft Word Starter 2010 9014006604070000', '/n', 'C:\\chat\\plan.docx'],
    ])
    expect(
      commandWithFile('"C:\\Office\\WINWORD.EXE" /n "%1" /o "%u"', 'C:\\a b\\x&y.docx'),
    ).toEqual(['C:\\Office\\WINWORD.EXE', ['/n', 'C:\\a b\\x&y.docx', '/o']])
    // A name that starts with - or / stays one argument: the path is always absolute.
    expect(commandWithFile(STARTER_WORD, 'C:\\chat\\-n.docx')?.[1].at(-1)).toBe('C:\\chat\\-n.docx')
    expect(commandWithFile('"C:\\Office\\WINWORD.EXE" "%1"', 'C:\\chat\\-o.docx')?.[1]).toEqual([
      'C:\\chat\\-o.docx',
    ])
    // DDE: the command takes no file, so the app shows the file in its folder instead.
    expect(commandWithFile(STARTER_EXCEL, 'C:\\chat\\budget.xlsx')).toBeNull()
    expect(commandWithFile('"C:\\x\\a.exe" "%1" %ODD%', 'C:\\f.docx')).toBeNull()
  })
})

describe('isLaunchedOffice', () => {
  it("names only Office Starter's program of the file's own type", () => {
    expect(isLaunchedOffice('.docx', 'Q:\\140066.deu\\Office14\\WINWORDC.EXE')).toBe(true)
    expect(isLaunchedOffice('.docx', 'C:\\Office\\WINWORD.EXE')).toBe(false)
    expect(isLaunchedOffice('.xlsx', 'Q:\\x\\EXCELC.EXE')).toBe(true)
    expect(isLaunchedOffice('.docx', 'Q:\\x\\EXCELC.EXE')).toBe(false)
    expect(isLaunchedOffice('.docx', 'C:\\x\\notepad.exe')).toBe(false)
  })
})

describe('startProgram', () => {
  it("hands the program none of the app's own variables or credentials", async () => {
    const env = officeEnvironment({
      PATH: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      HARNESS_SERVER_URL: 'x',
      VITE_HARNESS_SERVER_URL: 'x',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--x',
      ANTHROPIC_API_KEY: 'k',
      OPENAI_API_KEY: 'k',
      GH_TOKEN: 't',
      MY_SECRET: 's',
    })
    expect(Object.keys(env).sort()).toEqual(['PATH', 'SystemRoot'])
    // The real start: a program that writes the names it received.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'start-program-'))
    const out = path.join(dir, 'env.json')
    process.env.HARNESS_PROBE_FOR_TEST = 'must not arrive'
    try {
      const started = await startProgram(process.execPath, [
        '-e',
        `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(process.env)))`,
      ])
      expect(typeof started).toBe('object')
      let names: string[] = []
      for (let tries = 0; tries < 50 && names.length === 0; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        names = await import('node:fs/promises')
          .then(({ readFile }) => readFile(out, 'utf8'))
          .then((text) => JSON.parse(text) as string[])
          .catch(() => [])
      }
      expect(names.length).toBeGreaterThan(0)
      expect(names.some((name) => /^HARNESS_|^VITE_|^NODE_OPTIONS$/i.test(name))).toBe(false)
    } finally {
      delete process.env.HARNESS_PROBE_FOR_TEST
    }
  }, 20000)

  it('refuses a program that is not a full path', async () => {
    await expect(startProgram('-n.exe', ['/x'])).resolves.toBe('not a full path')
  })
})

// What this laptop registers (read on 19 Dec): Excel Starter's only command is DDE; its Start menu
// shortcut is CVH.EXE "Microsoft Excel Starter 2010 9014006604070000".
describe('starterCommand', () => {
  const launcher = CVH
  it("derives Excel Starter's launcher form from the registered DDE command", () => {
    expect(starterCommand('.xlsx', STARTER_EXCEL, launcher)).toBe(
      `"${CVH}" "Microsoft Excel Starter 2010 9014006604070000" "%1"`,
    )
    const derived = starterCommand('.xlsx', STARTER_EXCEL, launcher) ?? ''
    expect(commandWithFile(derived, 'C:\\chat\\sheet.xlsx')).toEqual([
      CVH,
      ['Microsoft Excel Starter 2010 9014006604070000', 'C:\\chat\\sheet.xlsx'],
    ])
    expect(isOfficeLauncher('.xlsx', derived, handler)).toBe(true)
  })

  it('derives nothing for another type, another program, a non-DDE command or an odd app name', () => {
    expect(starterCommand('.docx', STARTER_EXCEL, launcher)).toBeNull()
    expect(
      starterCommand(
        '.xlsx',
        `"C:\\x\\other.exe" "Microsoft Excel Starter 2010 1" Excel /dde`,
        launcher,
      ),
    ).toBeNull()
    expect(
      starterCommand('.xlsx', `"${SFTDDE}" "Microsoft Excel Starter 2010 1" Excel`, launcher),
    ).toBeNull()
    expect(starterCommand('.xlsx', `"${SFTDDE}" "Some Suite" Excel /dde`, launcher)).toBeNull()
    expect(
      starterCommand('.xlsx', `"${SFTDDE}" "Microsoft Excel \\"x\\" & y" Excel /dde`, launcher),
    ).toBeNull()
    expect(starterCommand('.xlsx', STARTER_EXCEL, null)).toBeNull()
  })

  it.runIf(process.platform === 'win32' && existsSync(CVH))(
    "verifies the derived launcher on this machine by cvh.exe's real signature",
    async () => {
      const derived = starterCommand('.xlsx', STARTER_EXCEL) ?? ''
      expect(commandParts(derived)?.program.toLowerCase()).toBe(CVH.toLowerCase())
      expect(isOfficeLauncher('.xlsx', derived, await readSigner(CVH, script))).toBe(true)
    },
    30000,
  )
})
