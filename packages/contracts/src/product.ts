/**
 * The product's visible name. Mirrored from the repository's product.json by
 * tools/scripts/product-name.js: change the name there and run that script with --write.
 *
 * Only the name people read lives here. The identity installed copies rely on (the app id
 * dev.tastecode.desktop, the data folders, the release repository and the installer asset
 * names, markers stored in chats) does not follow it; tools/scripts/product-name-allowlist.json
 * lists each of those places and why it stays.
 *
 * A light entry (`@harness/contracts/product`): importing it evaluates no schema, so the
 * desktop shell can read it at start.
 */

/** What text says: sentences, prompts, status and error messages, the page title. */
export const PRODUCT_NAME = 'TasteCode'

/**
 * What the operating system shows for the app: window titles, the tray, the installer and
 * its shortcuts, the macOS app bundle and menus, process names in Task Manager.
 */
export const PRODUCT_OS_NAME = 'Taste Code'
