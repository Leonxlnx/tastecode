import { PRODUCT_NAME } from '@harness/contracts/product'

/**
 * What a start that only asks something prints: the version, or how to start the app. Undefined
 * for every other start.
 */
export function commandLineAnswer(args: readonly string[], version: string): string | undefined {
  if (args.includes('--version') || args.includes('-v')) return version
  if (args.includes('--help') || args.includes('-h'))
    return `${PRODUCT_NAME} ${version}. Start it without options to open the app; --version prints the version.`
  return undefined
}
