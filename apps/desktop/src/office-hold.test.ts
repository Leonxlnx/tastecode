import { once } from 'node:events'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnCli } from '@harness/proc'
import { describe, expect, it } from 'vitest'
import {
  ancestry,
  holdEndText,
  type HoldEnd,
  descendsFrom,
  descendsFromImage,
  holdArgs,
  holdForOffice,
  powershell,
} from './office-hold.js'
import { isOfficeHolder, officeNames, readSigner } from './office-launcher.js'

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'resources',
  'hold-for-office.ps1',
)
const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n'
const never = async () => false
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether an operation is refused by Windows right now. */
const refused = async (operation: () => Promise<unknown>) => {
  try {
    await operation()
    return false
  } catch {
    return true
  }
}

/**
 * Starts a helper, one at a time: its start compiles C#, the only busy second of a test. The
 * tests below overlap in what follows, which is mostly the helper's own pauses.
 */
let lastStart: Promise<unknown> = Promise.resolve()
const startHold = (...args: Parameters<typeof holdForOffice>) => {
  const start = lastStart.then(() => holdForOffice(...args))
  lastStart = start.catch(() => undefined)
  return start
}

/** The program a stand-in for Office runs: it keeps the file it is given open. */
const OPEN_AND_WAIT = "require('fs').openSync(process.argv[1], 'r'); setInterval(() => {}, 1000)"

/**
 * A temp folder of one test's own with a marked document in it: the tests run side by side and
 * share nothing.
 */
async function place(name = 'plan.docx') {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'office-hold-')))
  const folder = path.join(dir, 'chat')
  await mkdir(folder)
  const file = path.join(folder, name)
  await writeFile(file, 'the document')
  const stream = () => `${file}:Zone.Identifier`
  await writeFile(stream(), MARK)
  await writeFile(path.join(folder, 'other.docx'), 'unmarked copy')

  /** Everything a swap would need, each tried once; true where Windows refused it. */
  const attempts = async () => ({
    renameOver: await refused(() => rename(path.join(folder, 'other.docx'), file)),
    remove: await refused(() => unlink(file)),
    move: await refused(async () => {
      await rename(file, path.join(dir, 'moved.docx'))
      await rename(path.join(dir, 'moved.docx'), file)
    }),
    renameFolder: await refused(async () => {
      await rename(folder, path.join(dir, 'chat2'))
      await rename(path.join(dir, 'chat2'), folder)
    }),
    writeMark: await refused(() => writeFile(stream(), '[ZoneTransfer]\r\nZoneId=0\r\n')),
    removeMark: await refused(() => unlink(stream())),
  })

  /** A stand-in for Office: another process that keeps the file open (read, sharing read and write). */
  const holder = async () => {
    const opener = path.join(dir, 'open-and-wait.ps1')
    await writeFile(
      opener,
      "param([string]$Path)\n$f = [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')\nStart-Sleep -Seconds 30\n",
    )
    return spawnCli(powershell(), [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      opener,
      file,
    ])
  }
  /** Whether the hold still stands: the mark cannot be written while it does. */
  const held = () => refused(() => writeFile(stream(), MARK))

  /** A stand-in for WINWORDC.EXE: a copy of node under its own name that runs `code` with `arg`. */
  const standIn = async (name: string, code: string, arg: string) => {
    const exe = path.join(dir, name)
    await copyFile(process.execPath, exe)
    return spawnCli(exe, ['-e', code, arg])
  }

  return { dir, folder, file, stream, attempts, holder, held, standIn }
}

// The real helper and the real kernel: a temp folder of the test's own, no Office app.
describe.runIf(process.platform === 'win32')(
  'holdForOffice on this machine',
  { concurrent: true, timeout: 180_000 },
  () => {
    it('while held, Windows refuses every swap and keeps the mark; reading still works', async () => {
      const { file, stream, attempts } = await place()
      const hold = await startHold(file, script, never)
      expect(hold).not.toBeNull()
      try {
        expect(await attempts()).toEqual({
          renameOver: true,
          remove: true,
          move: true,
          renameFolder: true,
          writeMark: true,
          removeMark: true,
        })
        expect(await readFile(file, 'utf8')).toBe('the document')
        expect(await readFile(stream(), 'utf8')).toBe(MARK)
      } finally {
        hold?.release()
      }
    })

    it('lets go when released, and everything works again', async () => {
      const { folder, file, stream } = await place()
      const hold = await startHold(file, script, never)
      expect(hold).not.toBeNull()
      hold?.release()
      // The helper ends as its input closes; give Windows a moment to close the handles.
      for (let tries = 0; tries < 40; tries++) {
        if (!(await refused(() => writeFile(stream(), MARK)))) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      await expect(rename(path.join(folder, 'other.docx'), file)).resolves.toBeUndefined()
      expect(await readFile(file, 'utf8')).toBe('unmarked copy')
    })

    it('never leaves a handle behind when the helper is killed', async () => {
      const { folder, file, stream } = await place()
      const child = spawnCli(powershell(), holdArgs(file, script))
      child.stdout.setEncoding('utf8')
      let out = ''
      child.stdout.on('data', (chunk: string) => (out += chunk))
      for (let tries = 0; tries < 100 && !out.includes('HELD'); tries++)
        await new Promise((resolve) => setTimeout(resolve, 100))
      expect(out).toContain('HELD')
      expect(await refused(() => unlink(stream()))).toBe(true)
      child.kill()
      await once(child, 'exit')
      await expect(unlink(stream())).resolves.toBeUndefined()
      await expect(rename(path.join(folder, 'other.docx'), file)).resolves.toBeUndefined()
    })

    it('holds nothing for a file without the mark: no hold, so no open', async () => {
      const { file, stream } = await place()
      await unlink(stream())
      await expect(startHold(file, script, never)).resolves.toBeNull()
    })

    it('holds nothing when the helper cannot start', async () => {
      const { dir, file } = await place()
      await expect(startHold(file, path.join(dir, 'no-such-script.ps1'), never)).resolves.toBeNull()
    })

    it('lets go once a process the app accepts as Office has the file open', async () => {
      const { file, holder, held } = await place()
      const seen: string[] = []
      const hold = await startHold(file, script, async (program) => {
        seen.push(program)
        return path.basename(program).toLowerCase() === 'powershell.exe'
      })
      expect(hold).not.toBeNull()
      hold?.opened()
      expect(await held()).toBe(true)
      const other = await holder()
      try {
        let free = false
        for (let tries = 0; tries < 60 && !free; tries++) {
          await sleep(250)
          free = !(await held())
        }
        expect(free).toBe(true)
        expect(seen.some((program) => /powershell\.exe$/i.test(program))).toBe(true)
        // The helper never reports itself.
        expect(seen).toHaveLength(1)
      } finally {
        other.kill()
      }
    })

    it('keeps holding a file named Word.docx while a holder that is not Office has it open, until the ceiling', async () => {
      const { file, holder, held } = await place('Word.docx')
      const seen: string[] = []
      const hold = await startHold(
        file,
        script,
        async (program) => {
          seen.push(program)
          return false
        },
        9000,
      )
      expect(hold).not.toBeNull()
      hold?.opened()
      const other = await holder()
      try {
        await sleep(5000)
        expect(seen.length).toBe(1)
        expect(await held()).toBe(true)
        let free = false
        for (let tries = 0; tries < 40 && !free; tries++) {
          await sleep(250)
          free = !(await held())
        }
        expect(free).toBe(true)
      } finally {
        other.kill()
      }
    })

    it('keeps holding when Windows reports no holder at all (a Restart Manager failure), until the ceiling', async () => {
      const { dir, file } = await place()
      // A stand-in helper: says HELD, then reports nothing, and logs what the app tells it.
      const log = path.join(dir, 'fake.log')
      const fake = path.join(dir, 'fake-hold.ps1')
      await writeFile(
        fake,
        `param([string]$Path)\n[Console]::Out.WriteLine('HELD')\n[Console]::Out.Flush()\nwhile ($null -ne ($l = [Console]::In.ReadLine())) { Add-Content -LiteralPath '${log}' $l }\nAdd-Content -LiteralPath '${log}' 'EXIT'\n`,
      )
      const hold = await startHold(file, fake, async () => true, 4000)
      expect(hold).not.toBeNull()
      hold?.opened()
      await sleep(2500)
      expect((await readFile(log, 'utf8')).split(/\r?\n/).filter(Boolean)).toEqual(['OPENED'])
      await sleep(3500)
      expect((await readFile(log, 'utf8')).split(/\r?\n/).filter(Boolean)).toEqual([
        'OPENED',
        'RELEASE',
        'EXIT',
      ])
    })

    it('lets go once an accepted Starter has THIS file open, found by file identity', async () => {
      const { file, held, standIn } = await place()
      const ends: HoldEnd[] = []
      const lines: string[] = []
      const hold = await startHold(file, script, never, 60000, {
        isStarter: (program) => /standin-a\.exe$/i.test(program),
        watch: ['standin-a.exe'],
        onEvent: (event) => ('end' in event ? ends.push(event.end) : lines.push(event.line)),
      })
      expect(hold).not.toBeNull()
      hold?.opened()
      await sleep(2500)
      expect(await held()).toBe(true)
      const office = await standIn('standin-a.exe', OPEN_AND_WAIT, file)
      try {
        let free = false
        for (let tries = 0; tries < 60 && !free; tries++) {
          await sleep(250)
          free = !(await held())
        }
        expect(free).toBe(true)
        expect(lines.some((line) => /^RUNNING \d+ \S+ .*standin-a\.exe$/i.test(line))).toBe(true)
        expect(lines.some((line) => /^HANDLES \d+@\d+ found \d+ via process$/.test(line))).toBe(
          true,
        )
        expect(ends.map((end) => end.reason)).toEqual(['starter'])
      } finally {
        office.kill()
      }
    }, 60000)

    it('does not let go for a Starter that has another file of the same name open', async () => {
      const { dir, file, held, standIn } = await place()
      const elsewhere = path.join(dir, 'elsewhere')
      await mkdir(elsewhere)
      await writeFile(path.join(elsewhere, 'plan.docx'), 'another file, same name')
      const ends: HoldEnd[] = []
      const lines: string[] = []
      const hold = await startHold(file, script, never, 8000, {
        isStarter: (program) => /standin-b\.exe$/i.test(program),
        watch: ['standin-b.exe'],
        onEvent: (event) => ('end' in event ? ends.push(event.end) : lines.push(event.line)),
      })
      const other = await standIn('standin-b.exe', OPEN_AND_WAIT, path.join(elsewhere, 'plan.docx'))
      try {
        hold?.opened()
        await sleep(5000)
        expect(await held()).toBe(true)
        expect(lines.some((line) => /^HANDLES \d+@\d+ notfound \d+ via process$/.test(line))).toBe(
          true,
        )
        await sleep(4500)
        expect(ends).toHaveLength(1)
        expect(ends[0]).toMatchObject({
          reason: 'ceiling',
          handles: expect.stringMatching(/standin-b\.exe notfound \d+ via process/i),
        })
      } finally {
        other.kill()
      }
    }, 60000)

    it('never hangs on a Starter that holds only pipes and sockets: the ceiling still ends the hold on time', async () => {
      const { file, standIn } = await place()
      const ends: HoldEnd[] = []
      const hold = await startHold(file, script, never, 7000, {
        isStarter: (program) => /standin-c\.exe$/i.test(program),
        watch: ['standin-c.exe'],
        onEvent: (event) => ('end' in event ? ends.push(event.end) : undefined),
      })
      const piper = await standIn(
        'standin-c.exe',
        "const net = require('net'); const pipe = '\\\\\\\\.\\\\pipe\\\\office-hold-' + process.pid; net.createServer((s) => s.pipe(s)).listen(pipe, () => { const c = net.connect(pipe); c.write('x') }); net.createServer().listen(0, '127.0.0.1')",
        'unused',
      )
      try {
        const began = Date.now()
        hold?.opened()
        for (let tries = 0; tries < 60 && ends.length === 0; tries++) await sleep(250)
        expect(ends.map((end) => end.reason)).toEqual(['ceiling'])
        expect(Date.now() - began).toBeLessThan(20000)
      } finally {
        piper.kill()
      }
    }, 60000)
    it('starts no second handle check while the last one still runs (a check that hangs)', async () => {
      const { file, held, standIn } = await place()
      const lines: string[] = []
      const hold = await startHold(file, script, never, 60000, {
        isStarter: (program) => /standin-d\.exe$/i.test(program),
        watch: ['standin-d.exe'],
        // Each check sleeps 4 s inside, the loop waits 0.5 s for it.
        helperArgs: ['-CheckLimitMs', '500', '-CheckDelayMs', '4000'],
        onEvent: (event) => ('end' in event ? undefined : lines.push(event.line)),
      })
      const office = await standIn('standin-d.exe', OPEN_AND_WAIT, file)
      try {
        hold?.opened()
        const checks = () => lines.filter((line) => /^HANDLES \d+@\d+ /.test(line))
        for (let tries = 0; tries < 60 && !checks().some((line) => line.endsWith(' busy')); tries++)
          await sleep(250)
        await sleep(2500)
        expect(checks().some((line) => line.endsWith(' busy'))).toBe(true)
        // Said once while it stays busy, not every second; one timeout per hanging check.
        expect(
          checks().filter((line) => line.endsWith(' error timeout')).length,
        ).toBeLessThanOrEqual(2)
        expect(checks().filter((line) => line.endsWith(' busy')).length).toBeLessThanOrEqual(2)
        expect(await held()).toBe(true)
        hold?.release()
      } finally {
        office.kill()
      }
    }, 60000)

    it('never takes a found for a reused id, and names a refusal in the ceiling line', async () => {
      const { dir, file } = await place()
      // A stand-in helper that reports an accepted Starter 77 started at 1000, then a "found" for a
      // process 77 started at 2000 (the id reused), then that its own 77 refused handle access.
      const fake = path.join(dir, 'fake-reuse.ps1')
      const image = Buffer.from('Q:\\Office14\\WINWORDC.EXE', 'utf8').toString('base64')
      await writeFile(
        fake,
        [
          'param([string]$Path)',
          "[Console]::Out.WriteLine('HELD'); [Console]::Out.Flush()",
          '$null = [Console]::In.ReadLine()',
          `[Console]::Out.WriteLine('RUNNING 77 77@1000@${image} Q:\\Office14\\WINWORDC.EXE')`,
          "[Console]::Out.WriteLine('HANDLES 77@2000 found 3')",
          "[Console]::Out.WriteLine('HANDLES 77@1000 refused 5'); [Console]::Out.Flush()",
          'while ($null -ne [Console]::In.ReadLine()) { }',
          '',
        ].join('\n'),
      )
      const ends: HoldEnd[] = []
      const hold = await startHold(file, fake, never, 3000, {
        isStarter: (program) => /WINWORDC\.EXE$/i.test(program),
        onEvent: (event) => ('end' in event ? ends.push(event.end) : undefined),
      })
      hold?.opened()
      for (let tries = 0; tries < 40 && ends.length === 0; tries++) await sleep(250)
      expect(ends).toEqual([{ reason: 'ceiling', handles: 'WINWORDC.EXE refused 5' }])
      expect(holdEndText('.docx', ends[0] ?? { reason: 'ceiling' })).toContain(
        'handle check: WINWORDC.EXE refused 5',
      )
    })
    it('falls back to the system-wide listing when listing one process is refused, and says so', async () => {
      const { file, standIn } = await place()
      const lines: string[] = []
      const ends: HoldEnd[] = []
      const hold = await startHold(file, script, never, 60000, {
        isStarter: (program) => /standin-f\.exe$/i.test(program),
        watch: ['standin-f.exe'],
        helperArgs: ['-NoProcessListing'],
        onEvent: (event) => ('end' in event ? ends.push(event.end) : lines.push(event.line)),
      })
      hold?.opened()
      const office = await standIn('standin-f.exe', OPEN_AND_WAIT, file)
      try {
        for (let tries = 0; tries < 80 && ends.length === 0; tries++) await sleep(250)
        expect(lines.some((line) => /^HANDLES \d+@\d+ found \d+ via system$/.test(line))).toBe(true)
        expect(ends.map((end) => end.reason)).toEqual(['starter'])
      } finally {
        office.kill()
      }
    }, 60000)

    it('checks a refusing process only every 10 s, and says the refusal once', async () => {
      const { file, standIn } = await place()
      const lines: string[] = []
      const hold = await startHold(file, script, never, 60000, {
        isStarter: (program) => /standin-g\.exe$/i.test(program),
        watch: ['standin-g.exe'],
        helperArgs: ['-RefuseChecks', '-TraceChecks'],
        onEvent: (event) => ('end' in event ? undefined : lines.push(event.line)),
      })
      const office = await standIn('standin-g.exe', OPEN_AND_WAIT, file)
      try {
        hold?.opened()
        await sleep(24000)
        const checks = lines.filter((line) => line.startsWith('CHECK '))
        // About one at the start and one 10 s and 20 s later; never one per scan.
        expect(checks.length).toBeGreaterThanOrEqual(2)
        expect(checks.length).toBeLessThanOrEqual(3)
        expect(lines.filter((line) => / refused 5$/.test(line))).toHaveLength(1)
        hold?.release()
      } finally {
        office.kill()
      }
    }, 60000)

    it('checks every 3 s once 30 s have passed without a find', async () => {
      const { dir, file, standIn } = await place()
      const lines: string[] = []
      const hold = await startHold(file, script, never, 60000, {
        isStarter: (program) => /standin-h\.exe$/i.test(program),
        watch: ['standin-h.exe'],
        helperArgs: ['-TraceChecks'],
        onEvent: (event) => ('end' in event ? undefined : lines.push(event.line)),
      })
      const elsewhere = path.join(dir, 'other-h.docx')
      await writeFile(elsewhere, 'another file')
      const office = await standIn('standin-h.exe', OPEN_AND_WAIT, elsewhere)
      try {
        hold?.opened()
        await sleep(45000)
        const times = lines
          .filter((line) => line.startsWith('CHECK '))
          .map((line) => Number(line.split(' ')[2]))
        const late = times.filter((ms) => ms > 33000)
        for (let i = 1; i < late.length; i++)
          expect((late[i] ?? 0) - (late[i - 1] ?? 0)).toBeGreaterThanOrEqual(2900)
        expect(late.length).toBeGreaterThanOrEqual(2)
        hold?.release()
      } finally {
        office.kill()
      }
    }, 70000)
    it('lets go within about three seconds once a regular Office (accepted by isOffice) has THIS file open', async () => {
      const { file, standIn } = await place()
      const ends: HoldEnd[] = []
      const hold = await startHold(
        file,
        script,
        async (program) => /standin-w\.exe$/i.test(program),
        60000,
        {
          isStarter: () => false,
          watch: ['standin-w.exe'],
          onEvent: (event) => ('end' in event ? ends.push(event.end) : undefined),
        },
      )
      hold?.opened()
      await sleep(12000) // past the Restart Manager's quick first ten seconds
      const office = await standIn('standin-w.exe', OPEN_AND_WAIT, file)
      try {
        const began = Date.now()
        for (let tries = 0; tries < 60 && ends.length === 0; tries++) await sleep(100)
        expect(ends.map((end) => end.reason)).toEqual(['office'])
        // The next look of the Restart Manager would come up to 20 s later.
        expect(Date.now() - began).toBeLessThan(9000)
      } finally {
        office.kill()
      }
    }, 60000)
    it('keeps holding when a program named like regular Office has THIS file open but fails the signature', async () => {
      const { file, held, standIn } = await place()
      // A copy of node named WINWORD.EXE: the name the app watches, but not signed by Microsoft.
      const signerScript = path.join(path.dirname(script), 'office-signer.ps1')
      const lines: string[] = []
      const ends: HoldEnd[] = []
      const asked: Array<[string, boolean]> = []
      const hold = await startHold(
        file,
        script,
        async (program) => {
          const office = isOfficeHolder('.docx', program, await readSigner(program, signerScript))
          asked.push([program, office])
          return office
        },
        12000,
        {
          isStarter: () => false,
          watch: officeNames('.docx'),
          onEvent: (event) => ('end' in event ? ends.push(event.end) : lines.push(event.line)),
        },
      )
      hold?.opened()
      const fake = await standIn('WINWORD.EXE', OPEN_AND_WAIT, file)
      try {
        const found = () => lines.some((line) => /^HANDLES \d+@\d+ found \d+ via /.test(line))
        for (let tries = 0; tries < 60 && !found(); tries++) await sleep(250)
        expect(found()).toBe(true)
        // Asked about it, refused by its signature: the hold stands until the ceiling.
        for (let tries = 0; tries < 80 && asked.length === 0; tries++) await sleep(250)
        expect(asked.some(([program, office]) => /WINWORD\.EXE$/i.test(program) && !office)).toBe(
          true,
        )
        expect(await held()).toBe(true)
        for (let tries = 0; tries < 60 && ends.length === 0; tries++) await sleep(250)
        expect(ends.map((end) => end.reason)).toEqual(['ceiling'])
      } finally {
        fake.kill()
      }
    }, 60000)

    it('asks the Restart Manager only while a watched program cannot be judged by its handles', async () => {
      const { dir, file, standIn } = await place()
      const elsewhere = path.join(dir, 'other-r.docx')
      await writeFile(elsewhere, 'another file')
      const office = await standIn('standin-r.exe', OPEN_AND_WAIT, elsewhere)
      try {
        const rmLines = async (helperArgs: string[]) => {
          const lines: string[] = []
          const hold = await startHold(file, script, never, 60000, {
            isStarter: (program) => /standin-r\.exe$/i.test(program),
            watch: ['standin-r.exe'],
            helperArgs,
            onEvent: (event) => ('end' in event ? undefined : lines.push(event.line)),
          })
          hold?.opened()
          await sleep(8000)
          hold?.release()
          return lines.filter((line) => line.startsWith('RM '))
        }
        // Judged by its handles (notfound): never asked (-1: no call made) in the first minute.
        expect(await rmLines([])).toEqual(['RM -1 0'])
        // Its handles refused: asked (234 with no one listed: only the helper itself has it open).
        expect(await rmLines(['-RefuseChecks'])).toContain('RM 234 0')
      } finally {
        office.kill()
      }
    }, 60000)

    it('drops a process whose own handle names another parent than the table (an id taken over)', async () => {
      const { file, standIn } = await place()
      const lines: string[] = []
      const ends: HoldEnd[] = []
      const hold = await startHold(file, script, never, 8000, {
        isStarter: (program) => /standin-p\.exe$/i.test(program),
        watch: ['standin-p.exe'],
        helperArgs: ['-SkewSnapshotParents'],
        onEvent: (event) => ('end' in event ? ends.push(event.end) : lines.push(event.line)),
      })
      hold?.opened()
      // A Starter that has THIS file open: without the skew it is found and ends the hold
      // ('lets go once an accepted Starter has THIS file open').
      const office = await standIn('standin-p.exe', OPEN_AND_WAIT, file)
      try {
        for (let tries = 0; tries < 60 && ends.length === 0; tries++) await sleep(250)
        // (The Restart Manager may still name it as a HOLDER: that way asks isOffice, here never.)
        expect(lines.some((line) => /^RUNNING .*standin-p\.exe$/i.test(line))).toBe(false)
        expect(lines.some((line) => line.startsWith('HANDLES '))).toBe(false)
        expect(ends.map((end) => end.reason)).toEqual(['ceiling'])
      } finally {
        office.kill()
      }
    }, 60000)

    it('says ceiling when no Office program ever takes the file, and released when the app lets go', async () => {
      const { file } = await place()
      const ends: HoldEnd[] = []
      const first = await startHold(file, script, never, 2000, {
        onEvent: (event) => ('end' in event ? ends.push(event.end) : undefined),
      })
      first?.opened()
      await sleep(3500)
      expect(ends).toEqual([{ reason: 'ceiling' }])
      const second = await startHold(file, script, never, 60000, {
        onEvent: (event) => ('end' in event ? ends.push(event.end) : undefined),
      })
      second?.opened()
      second?.release()
      expect(ends.at(-1)).toEqual({ reason: 'released' })
    })
  },
)

// The chain from the real run on 19 Dec 16:22: cvh.exe 42644 (started by the app) -> WINWORDC.EXE 19520.
describe('descendsFrom', () => {
  const cvhStart = Date.parse('2026-12-19T16:22:08.300+01:00')
  const wordStart = Date.parse('2026-12-19T16:22:10.100+01:00')
  const launcher = {
    pid: 42644,
    started: Date.parse('2026-12-19T16:22:08.250+01:00'),
    running: () => true,
  }

  it('accepts the recorded holder: WINWORDC 19520, child of the cvh 42644 the app started', () => {
    expect(
      descendsFrom(
        ancestry(`19520@${wordStart},42644@${cvhStart},17744@${cvhStart - 2000}`),
        launcher,
      ),
    ).toBe(true)
    // A grandchild (WINWORDC 44724, child of 19520) descends too.
    expect(
      descendsFrom(
        ancestry(`44724@${wordStart + 3000},19520@${wordStart},42644@${cvhStart}`),
        launcher,
      ),
    ).toBe(true)
  })

  it('refuses a holder that is not a descendant of that launcher', () => {
    expect(descendsFrom(ancestry(`30000@${wordStart},1234@${cvhStart}`), launcher)).toBe(false)
    expect(descendsFrom(ancestry(`19520@${wordStart}`), launcher)).toBe(false)
  })

  it('refuses a reused launcher id: same pid, other start time, or a parent started after its child', () => {
    // The pid 42644 belongs to a process started a minute later than the launcher.
    expect(
      descendsFrom(ancestry(`19520@${wordStart + 120000},42644@${cvhStart + 60000}`), launcher),
    ).toBe(false)
    // A parent that started after its child is not its parent: the walk stops there.
    expect(descendsFrom(ancestry(`19520@${wordStart},42644@${wordStart + 5000}`), launcher)).toBe(
      false,
    )
    // The launcher no longer runs, so its id may already be someone else's.
    expect(
      descendsFrom(ancestry(`19520@${wordStart},42644@${cvhStart}`), {
        ...launcher,
        running: () => false,
      }),
    ).toBe(false)
  })

  it('reads nothing past a malformed part', () => {
    expect(ancestry('19520@1,x,42644@2')).toEqual([{ pid: 19520, started: 1 }])
  })
})

// R5O-1: Word Starter already open when the person clicks. Its holder descends from the cvh.exe
// that started it earlier (the Start menu runs the same file), not from the one the app just started.
describe('descendsFromImage', () => {
  const cvh =
    'C:\\Program Files (x86)\\Common Files\\microsoft shared\\virtualization handler\\cvh.exe'
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
  const word = 'Q:\\140066.deu\\Office14\\WINWORDC.EXE'
  const earlier = Date.parse('2026-12-19T15:00:00+01:00')

  it('accepts an already-open Word whose running ancestor is the verified launcher file', () => {
    const chain = ancestry(
      `19520@${earlier + 2000}@${b64(word)},42644@${earlier}@${b64('C:\\Program Files (x86)\\Common Files\\Microsoft Shared\\Virtualization Handler\\CVH.EXE')}`,
    )
    expect(descendsFromImage(chain, cvh)).toBe(true)
  })

  it('refuses a holder whose ancestors are not that launcher, or whose ancestor exited', () => {
    const fake = 'C:\\Users\\x\\AppData\\Local\\Temp\\cvh.exe'
    expect(
      descendsFromImage(
        ancestry(`1@${earlier + 2000}@${b64(word)},2@${earlier}@${b64(fake)}`),
        cvh,
      ),
    ).toBe(false)
    // The launcher that started it has exited: it is not in the process table, so not in the chain.
    expect(descendsFromImage(ancestry(`19520@${earlier + 2000}@${b64(word)}`), cvh)).toBe(false)
    // A reused id: the "parent" started after the holder.
    expect(
      descendsFromImage(
        ancestry(`19520@${earlier}@${b64(word)},42644@${earlier + 5000}@${b64(cvh)}`),
        cvh,
      ),
    ).toBe(false)
  })

  it('keeps holding when the process table could not be read (no chain at all)', () => {
    expect(ancestry('-')).toEqual([])
    expect(descendsFromImage(ancestry('-'), cvh)).toBe(false)
    expect(descendsFrom(ancestry('-'), { pid: 42644, started: earlier, running: () => true })).toBe(
      false,
    )
  })

  it('refuses the launcher rule once the launcher the app started has exited', () => {
    expect(
      descendsFrom(ancestry(`19520@${earlier + 2000},42644@${earlier}`), {
        pid: 42644,
        started: earlier,
        running: () => false,
      }),
    ).toBe(false)
  })
})

describe('holdEndText', () => {
  it('names the reason and the program, never a folder', () => {
    const word = 'Q:\\140066.deu\\Office14\\WINWORDC.EXE'
    expect(holdEndText('.docx', { reason: 'starter', program: word, afterMs: 25300 })).toBe(
      'Office hold on a .docx ended: Office Starter program WINWORDC.EXE from the verified launcher has the file open (25 s after the open)',
    )
    expect(holdEndText('.docx', { reason: 'office', program: 'C:\\O\\WINWORD.EXE' })).toContain(
      'Office program WINWORD.EXE holds the file',
    )
    expect(holdEndText('.xlsx', { reason: 'ceiling' })).toContain('ceiling reached')
    expect(holdEndText('.xlsx', { reason: 'released' })).toContain('released by the app')
    expect(holdEndText('.xlsx', { reason: 'helper-exited' })).toContain('helper exited')
    for (const end of [
      { reason: 'office', program: word },
      { reason: 'starter', program: word, afterMs: 1 },
    ] as const)
      expect(holdEndText('.docx', end)).not.toContain('Q:\\')
  })
})
