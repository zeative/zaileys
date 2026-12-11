import { FFmpegProcessor, FileManager, type FileExtension } from './core.js';

export const ffmpegTransform = async (
  buffer: Buffer,
  inExt: FileExtension,
  outExt: FileExtension,
  label: string,
  options: string[] | ((tempIn: string) => string[] | Promise<string[]>),
): Promise<Buffer> => {
  const slug = label.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  const tempIn = FileManager.createTempPath(`${slug}_in`, inExt);
  const tempOut = FileManager.createTempPath(`${slug}_out`, outExt);
  try {
    /** Inside the try: a write that fails part way (full disk) has already created the file. */
    await FileManager.safeWriteFile(tempIn, buffer);
    const resolved = typeof options === 'function' ? await options(tempIn) : options;
    await FFmpegProcessor.process({
      input: tempIn,
      output: tempOut,
      options: resolved,
      onEnd: async () => undefined,
      onError: async () => undefined,
    });
    return await FileManager.safeReadFile(tempOut);
  } catch (error: unknown) {
    throw new Error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await FileManager.cleanup([tempIn, tempOut]);
  }
};
