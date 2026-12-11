import { existsSync, writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const { created, processMock } = vi.hoisted(() => ({
  created: [] as string[],
  processMock: vi.fn(async () => undefined),
}))

vi.mock('../../src/media/ffmpeg/core.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/media/ffmpeg/core.js')>(
    '../../src/media/ffmpeg/core.js',
  )
  return {
    ...actual,
    FFmpegProcessor: { process: processMock },
    FileManager: {
      ...actual.FileManager,
      createTempPath: (prefix: string, ext: never) => {
        const path = actual.FileManager.createTempPath(prefix, ext)
        created.push(path)
        return path
      },
      cleanup: (files: string[]) => actual.FileManager.cleanup(files),
      safeReadFile: (path: string) => actual.FileManager.safeReadFile(path),
      /** A full disk: the file is created, then the write fails part way. */
      safeWriteFile: async (path: string) => {
        writeFileSync(path, Buffer.from('partial'))
        throw new Error(`Failed to write file: ${path}`)
      },
    },
  }
})

import { ffmpegTransform } from '../../src/media/ffmpeg/transform.js'

describe('ffmpegTransform when the input write fails', () => {
  it('removes the partly written temp input and never starts ffmpeg', async () => {
    const err = await ffmpegTransform(Buffer.from('src'), 'mp4', 'ogg', 'Sticker sound conversion', []).catch(
      (e: unknown) => e,
    )
    expect(created).toHaveLength(2)
    for (const path of created) expect(existsSync(path)).toBe(false)
    expect(processMock).not.toHaveBeenCalled()
    expect((err as Error).message).toContain('Failed to write file')
  })
})
