/** The request may have run on the computer before the link dropped. */
export class IndeterminateError extends Error {
  override name = 'IndeterminateError'
}

export class ServerError extends Error {
  override name = 'ServerError'
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message)
  }
}

export type LinkIssue = {
  title: string
  message: string
  action: 'settings' | 'retry' | 'scan'
}

/** Only an authenticated refusal or an explicit OS verdict identifies a cause. */
export function linkIssue(code: string): LinkIssue {
  const retry = (title: string, message: string): LinkIssue => ({ title, message, action: 'retry' })
  const scan = (title: string, message: string): LinkIssue => ({ title, message, action: 'scan' })
  switch (code) {
    case 'local_network_denied':
      return {
        title: 'Local Network is off',
        message: 'Turn on Local Network for Syntax in Settings.',
        action: 'settings',
      }
    case 'offline':
      return retry(
        'No network',
        'Connect your phone to Wi-Fi or turn on mobile data for Tailscale.',
      )
    case 'refused':
      return retry(
        'Syntax isn’t answering',
        'The address answered but took no connection. Open Syntax on your computer and check that phone access is on in Settings › Phone.',
      )
    case 'link_timeout':
      return retry(
        'Link timed out',
        'An address answered but the secure link did not open, so check Syntax and your network.',
      )
    case 'closed':
      return retry('Connection closed', 'Check that Syntax is open and phone access is still on.')
    case 'disabled':
      return retry('Phone access is off', 'Turn on phone access in Syntax under Settings › Phone.')
    case 'not_paired':
      return scan(
        'Phone no longer paired',
        'Show a new code in Syntax under Settings › Phone › Pair a phone.',
      )
    case 'pairing_used':
      return scan('Code already used', 'This code has already paired a phone.')
    case 'pairing_expired':
      // The desktop also returns this for cancelled, replaced and spent codes.
      return scan(
        'Code no longer valid',
        'This code expired, was used or was cancelled on the computer.',
      )
    case 'update_required':
      return retry(
        'Versions don’t match',
        'Update Syntax on both your phone and your computer, then try again.',
      )
    case 'wrong_computer':
      return retry(
        'Computer not verified',
        'Check the computer’s address in Syntax and make sure both apps are up to date.',
      )
    case 'bad_key':
    case 'bad_hello':
      return scan(
        'Couldn’t pair',
        'Check that both apps are up to date and show a new code in Syntax.',
      )
    case 'keychain':
      return scan('Couldn’t save pairing', 'Unlock your phone and show a new code in Syntax.')
    case 'integrity':
    case 'encrypt':
      return retry('Secure link interrupted', 'Check your network and reconnect to Syntax.')
    case 'timeout':
    case 'unreachable':
    case 'not_found':
    case 'no_address':
      return retry(
        'No address answered',
        'Check Wi-Fi or Tailscale, then open Syntax and check phone access.',
      )
    default:
      return retry(
        'Couldn’t connect',
        'Check your network, open Syntax and check Settings › Phone.',
      )
  }
}
