import type { AnyMessageContent, proto } from 'baileys'
import { Media, MimeValidator } from '../../media/index.js'
import { ZaileysBuilderError } from '../errors.js'
import { loadMedia } from '../media-loader.js'
import type { MediaSource, StickerOptions } from '../types.js'
import { RELAY_CONTENT_KEY } from './buttons.js'

export type StickerContent = {
  sticker: Buffer
  isAnimated?: boolean
}

/** Sound sticker parts, uploaded by the builder just before the relay. */
export const RELAY_SOUND_STICKER_KEY = '__zaileysSoundSticker'

export type SoundSticker = {
  webp: Buffer
  ogg: Buffer
  seconds: number
  isAnimated: boolean
}

/**
 * WhatsApp plays a sticker's sound from StickerMessage.audioMessage (field 26). A plain field, not a
 * hidden encoder hook, so the store's copy of the sent sticker keeps the sound for resends and forwards.
 */
export const attachStickerAudio = (
  sticker: proto.Message.IStickerMessage,
  audio: proto.Message.IAudioMessage,
): proto.Message.IStickerMessage => {
  sticker.audioMessage = audio
  return sticker
}

const buildSoundSticker = async (
  buffer: Buffer,
  mime: string,
  opts: StickerOptions & { sound: true | MediaSource },
): Promise<AnyMessageContent> => {
  const audioBuffer = opts.sound === true ? buffer : (await loadMedia(opts.sound)).buffer
  let webp: Buffer
  let sound: { ogg: Buffer; seconds: number }
  try {
    webp = await new Media(buffer).sticker.create(opts)
  } catch (err) {
    throw new ZaileysBuilderError('MEDIA_LOAD_FAILED', `sticker() conversion failed: ${(err as Error).message}`, {
      cause: err,
    })
  }
  try {
    sound = await new Media(audioBuffer).audio.stickerSound()
  } catch (err) {
    throw new ZaileysBuilderError(
      'MEDIA_LOAD_FAILED',
      `sticker() sound: source has no usable audio track (${(err as Error).message})`,
      { cause: err },
    )
  }
  const soundSticker: SoundSticker = {
    webp,
    ogg: sound.ogg,
    seconds: sound.seconds,
    isAnimated: opts.animated ?? MimeValidator.isAnimated(mime),
  }
  return { [RELAY_CONTENT_KEY]: {}, [RELAY_SOUND_STICKER_KEY]: soundSticker } as unknown as AnyMessageContent
}

export const buildStickerContent = async (
  src: MediaSource,
  opts?: StickerOptions,
): Promise<AnyMessageContent> => {
  const { buffer, mime } = await loadMedia(src)
  if (opts?.sound !== undefined && opts.sound !== false) {
    return buildSoundSticker(buffer, mime, opts as StickerOptions & { sound: true | MediaSource })
  }
  let webp: Buffer
  try {
    webp = await new Media(buffer).sticker.create(opts)
  } catch (err) {
    throw new ZaileysBuilderError('MEDIA_LOAD_FAILED', `sticker() conversion failed: ${(err as Error).message}`, {
      cause: err,
    })
  }
  const content: StickerContent = { sticker: webp, isAnimated: opts?.animated ?? false }
  return content as unknown as AnyMessageContent
}
