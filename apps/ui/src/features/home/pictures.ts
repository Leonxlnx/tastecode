/**
 * The pictures that go to the agent with a wish: "something like this". Small copies, made as they
 * are added (which also drops where they were taken), and only for as long as they are needed.
 */
import type { ChatPart } from '@yolren/contracts'
import { PictureError, preparePicture } from './picture'

export const MOST_PICTURES = 3
/** As large as an agent looks at one closely. */
const EDGE = 1024

export interface Picture {
  id: string
  /** The copy itself, as a data URL. */
  url: string
  part: ChatPart
}

export async function pictureFrom(file: File): Promise<Picture> {
  const url = await preparePicture(file, EDGE)
  const [, mime = 'image/webp', data = ''] = /^data:([^;,]+)[^,]*,(.*)$/s.exec(url) ?? []
  const name = `picture.${mime.split('/')[1]}`
  return { id: crypto.randomUUID(), url, part: { image: { name, mime, data } } }
}

export const whyNot = (error: unknown) =>
  error instanceof PictureError ? error.message : 'That picture could not be opened.'
