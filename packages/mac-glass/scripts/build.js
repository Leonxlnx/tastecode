// Compiles the Liquid Glass addon on macOS. Windows and Linux don't use it, so they skip.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

if (process.platform !== 'darwin') {
  console.log('@yolren/mac-glass: not macOS, skipping the native build')
  process.exit(0)
}

execFileSync(process.execPath, [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild'], {
  cwd: path.join(__dirname, '..'),
  stdio: 'inherit',
})
