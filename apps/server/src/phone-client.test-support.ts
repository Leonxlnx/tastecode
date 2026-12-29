import { once } from 'node:events'
import { WebSocket } from 'ws'
import { expect } from 'vitest'
import { generateNoiseKeyPair, NoiseInitiator, type NoiseSession } from './phone-noise.js'

export async function phoneLink(port: number, serverKey: string, hello: Record<string, unknown>) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/link`)
  await once(socket, 'open')
  const initiator = new NoiseInitiator({
    staticKey: generateNoiseKeyPair(),
    remoteStaticKey: Buffer.from(serverKey, 'base64url'),
  })
  const frames: Array<Record<string, unknown>> = []
  // The welcome frame follows the handshake reply at once, so one listener reads both.
  const handshake = new Promise<{ payload: Buffer; session: NoiseSession }>((resolve) => {
    let session: NoiseSession | undefined
    let accepted = false
    socket.on('message', (data: Buffer) => {
      if (!session) {
        const read = initiator.readMessage2(data)
        expect(read.payload.length).toBe(0)
        session = read.session
        socket.send(session.send.encrypt(Buffer.from(JSON.stringify(hello))))
        return
      }
      const payload = session.receive.decrypt(data)
      if (accepted) frames.push(JSON.parse(payload.toString()))
      else {
        accepted = true
        resolve({ payload, session })
      }
    })
  })
  socket.send(initiator.writeMessage1(Buffer.alloc(0)))
  const { payload, session } = await handshake
  return { answer: JSON.parse(payload.toString()), socket, session, frames }
}

export function send(link: { socket: WebSocket; session: NoiseSession }, frame: unknown) {
  link.socket.send(link.session.send.encrypt(Buffer.from(JSON.stringify(frame))))
}
