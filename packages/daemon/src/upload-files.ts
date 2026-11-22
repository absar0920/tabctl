import { readFile, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import { MAX_UPLOAD_BYTES, TabctlError, type UploadFile } from '@tabctl/protocol';

/** Common upload types; anything else is sent as `application/octet-stream`. */
const MIME_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.m4a': 'audio/mp4',
  '.md': 'text/markdown',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
};

export const mimeType = (path: string): string =>
  MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';

/**
 * Reads the files of an `el.upload` so the extension can set them without the debugger. Every path must
 * be an absolute path to a readable regular file (E_INVALID_PARAMS otherwise, before the browser is
 * involved). Returns undefined when the files are larger than {@link MAX_UPLOAD_BYTES} together: the
 * debugger, which reads paths itself, is then the only way.
 */
export async function readUploadFiles(paths: readonly string[]): Promise<UploadFile[] | undefined> {
  const stats = await Promise.all(
    paths.map(async (path) => {
      if (!isAbsolute(path)) {
        throw new TabctlError('E_INVALID_PARAMS', `Upload path ${path} is not absolute.`, {
          hint: 'Pass absolute paths, e.g. "$PWD/photo.jpg".',
        });
      }
      try {
        const info = await stat(path);
        if (!info.isFile()) throw new Error('not a file');
        return info;
      } catch {
        throw new TabctlError('E_INVALID_PARAMS', `Upload file ${path} does not exist or is not a file.`);
      }
    }),
  );
  const total = stats.reduce((sum, info) => sum + info.size, 0);
  if (total > MAX_UPLOAD_BYTES) return undefined;
  return Promise.all(
    paths.map(async (path, i) => {
      let data: Buffer;
      try {
        data = await readFile(path);
      } catch (error) {
        throw new TabctlError('E_INVALID_PARAMS', `Cannot read upload file ${path}.`, { cause: error });
      }
      return {
        name: basename(path),
        type: mimeType(path),
        lastModified: Math.round(stats[i]?.mtimeMs ?? Date.now()),
        data: data.toString('base64'),
      };
    }),
  );
}
