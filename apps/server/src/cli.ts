#!/usr/bin/env node
import { runHeadlessCli } from './headless-cli.js'

async function run(args: string[]): Promise<void> {
  if (args[0] === 'devices') {
    const { runDeviceDaemon } = await import('./device-daemon.js')
    await runDeviceDaemon(args.slice(1))
    return
  }
  await runHeadlessCli(args)
}

void run(process.argv.slice(2)).catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[${process.argv[2] === 'devices' ? 'syntax-host' : 'harness'}] ${message}`)
  process.exitCode = 1
})
