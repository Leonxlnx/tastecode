/**
 * Settings › Browser, first: the browser you already use, for your agents. One row for each way
 * into it that the server knows (apps/server own-browser.ts), off until you connect it. A
 * connected row says how it stands; what is still to be done is one line under it with the one
 * button for it, and is looked at again when you come back to the window.
 */
import { useState } from 'react'
import type { OwnBrowserWay } from '@harness/contracts'
import { markOf } from '../brands'
import { openLink } from '../chat/store'
import { copyText } from '../clipboard'
import { Fold } from '../Fold'
import { setOwnBrowser, useOwnBrowser } from '../features/ownbrowser/store'
import { PRODUCT_NAME } from '../product'
import { ProviderLogo } from '../ProviderLogo'
import { Heading } from './parts'

type Todo = { state: string; text: string; page?: { label: string; url: string }; copy?: string }
type Words = {
  name: string
  about: string
  /** Whose mark it wears (brands.ts). */
  mark: string
  /** What connected means here, before the browser asks you something of its own. */
  asks?: string
  todo?: Partial<Record<NonNullable<OwnBrowserWay['needs']>, Todo>>
}

const NODE: Todo = {
  state: 'Needs Node.js',
  text: 'It runs with Node.js, a free program. Install it, then come back.',
  page: { label: 'Get Node.js', url: 'https://nodejs.org/en/download' },
}
const ACCESS: Todo = {
  state: 'Not allowed yet',
  text: `Let ${PRODUCT_NAME} reach your browser in System Settings, Privacy & Security, Files & Folders.`,
}

const WAYS: Record<string, Words> = {
  chrome: {
    name: 'Google Chrome',
    mark: 'chrome',
    about: 'Google’s own connection, with nothing to add to Chrome',
    asks: 'Chrome asks you first.',
    todo: {
      node: NODE,
      access: ACCESS,
      browser: {
        state: 'Chrome not found',
        text: 'Install Chrome, or connect another browser below.',
        page: { label: 'Get Chrome', url: 'https://www.google.com/chrome/' },
      },
      permission: {
        state: 'Not turned on in Chrome',
        text: 'Open this address in Chrome and turn on remote debugging:',
        copy: 'chrome://inspect/#remote-debugging',
      },
    },
  },
  playwright: {
    name: 'Playwright',
    mark: 'playwright',
    about: 'An extension for Chrome and Edge, by Microsoft',
    asks: 'Your browser asks you first.',
    todo: {
      node: NODE,
      access: ACCESS,
      extension: {
        state: 'Not installed',
        text: 'Add its extension in Chrome or Edge, then come back.',
        page: {
          label: 'Get the extension',
          url: 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm',
        },
      },
    },
  },
  browse: {
    name: 'OpenCode Browse',
    mark: 'opencode',
    about: 'An extension for Chrome, Edge, Brave, Arc and more',
    todo: {
      program: {
        state: 'Not installed',
        text: 'Set it up once as its page says, then come back.',
        page: { label: 'Open its page', url: 'https://opencode.ai/product/browse' },
      },
    },
  },
  aside: {
    name: 'Aside',
    mark: 'aside',
    about: 'If Aside is the browser you use',
    todo: {
      program: {
        state: 'Not installed',
        text: 'Install its command line tool in Aside, under Settings, Developers.',
        page: { label: 'Open its page', url: 'https://docs.aside.com/help/developers' },
      },
    },
  },
}

const FAILED: Todo = { state: 'Didn’t connect', text: 'Its server didn’t start.' }

function WayRow({ way, words, failed }: { way: OwnBrowserWay; words: Words; failed?: string }) {
  const [copied, setCopied] = useState(false)
  const todo =
    way.state === 'failed'
      ? { ...FAILED, ...(way.error ? { text: way.error } : {}) }
      : way.state === 'needs' && way.needs
        ? words.todo?.[way.needs]
        : undefined
  const about =
    way.state === 'off'
      ? words.about
      : way.state === 'checking'
        ? 'Connecting…'
        : way.state === 'connected'
          ? `Connected. Agents see what you’re signed in to.${words.asks ? ` ${words.asks}` : ''}`
          : (todo?.state ?? 'Not connected')
  return (
    <div className="yl-set__account f-own">
      <div className="yl-set__line" data-big="">
        <span className="yl-set__row yl-set__row--two">
          <span className="yl-set__icon">
            <ProviderLogo src={markOf(words.mark)!} />
          </span>
          <span className="yl-set__words">
            <span className="yl-set__name">{words.name}</span>
            <span
              className="yl-set__about"
              role="status"
              data-high={way.state === 'failed' ? '' : undefined}
              title={about}
            >
              {about}
            </span>
          </span>
        </span>
        <button
          className="yl-set__btn"
          aria-label={`${way.on ? 'Disconnect' : 'Connect'} ${words.name}`}
          onClick={() => setOwnBrowser(way.id, !way.on)}
        >
          {way.on ? 'Disconnect' : 'Connect'}
        </button>
      </div>
      <Fold>
        {todo && (
          <div className="yl-set__detail f-own-todo">
            <p className="yl-set__note">
              {todo.text}
              {todo.copy && <span className="f-own-todo__address">{todo.copy}</span>}
            </p>
            {todo.page ? (
              <button className="yl-set__btn" onClick={() => openLink(todo.page!.url)}>
                {todo.page.label}
              </button>
            ) : todo.copy ? (
              <button
                className="yl-set__btn"
                onClick={() => {
                  void copyText(todo.copy!).then(
                    () => setCopied(true),
                    () => {},
                  )
                }}
              >
                {copied ? 'Copied' : 'Copy address'}
              </button>
            ) : (
              <button className="yl-set__btn" onClick={() => setOwnBrowser(way.id, true)}>
                Try again
              </button>
            )}
          </div>
        )}
      </Fold>
      <Fold>
        {failed && (
          <div className="yl-set__detail">
            <p className="yl-set__note yl-set__note--error">{failed}</p>
          </div>
        )}
      </Fold>
    </div>
  )
}

export function OwnBrowser() {
  const { ways, failed } = useOwnBrowser()
  const known = ways.flatMap((way) => {
    const words = WAYS[way.id]
    return words ? [{ way, words }] : []
  })
  if (known.length === 0) return null
  return (
    <>
      <Heading title="Your own browser" />
      <p className="yl-set__hint">
        Let agents work in the browser you already use, with your sign-ins. They still use the one
        in {PRODUCT_NAME} first.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {known.map(({ way, words }) => (
            <WayRow
              key={way.id}
              way={way}
              words={words}
              {...(failed?.id === way.id ? { failed: failed.error } : {})}
            />
          ))}
        </div>
      </div>
    </>
  )
}
