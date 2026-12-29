const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)

/**
 * The words of a chat's steps come from the desktop's engine (`src/view/steps.ts`), so both say
 * the same. That folder is outside this app's own install: it is watched, and its imports are
 * found the way TypeScript finds them (`./x.js` is `./x.ts`).
 */
const ENGINE = path.resolve(__dirname, '../ui/src')
const CONTRACTS = path.resolve(__dirname, '../../packages/contracts/src')
config.watchFolders = [ENGINE, CONTRACTS]

const inherited = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  const resolve = inherited ?? context.resolveRequest
  if (!context.originModulePath.startsWith(ENGINE + path.sep))
    return resolve(context, name, platform)
  // Its protocol helpers come with every schema; the app has a slim stand-in (src/view/engine-dev.ts).
  if (name === '../core/dev')
    return resolve(context, path.join(__dirname, 'src/view/engine-dev'), platform)
  // The one file of the contracts that is only words: the product's name.
  if (name === '@harness/contracts/product')
    return resolve(context, path.join(CONTRACTS, 'product'), platform)
  return resolve(context, /^\.{1,2}\/.*\.js$/.test(name) ? name.slice(0, -3) : name, platform)
}

module.exports = config
