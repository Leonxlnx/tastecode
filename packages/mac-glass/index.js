// Loads the Liquid Glass addon on macOS. Everywhere else, or if it isn't built, both calls are no-ops.
let addon = null
if (process.platform === 'darwin') {
  try {
    addon = require('./build/Release/mac_glass.node')
  } catch {
    addon = null
  }
}

module.exports = {
  isSupported: () => Boolean(addon && addon.isSupported()),
  addGlass: (handle, options = {}) => Boolean(addon && addon.addGlass(handle, options)),
}
