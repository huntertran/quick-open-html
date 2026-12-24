import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** What a page may load by default. Data formats (json, xml, csv, txt) are left out: they can hold secrets. */
export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.apng': 'image/apng',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
};

const OPTIONAL_MIME_TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json',
  '.xml': 'text/xml',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

export function mimeType(file: string): string {
  const extension = path.extname(file).toLowerCase();
  return MIME_TYPES[extension] ?? OPTIONAL_MIME_TYPES[extension] ?? 'application/octet-stream';
}

export function normalizeExtensions(extensions: readonly string[]): Set<string> {
  return new Set(extensions.map((e) => `.${e.trim().replace(/^\./, '').toLowerCase()}`).filter((e) => e.length > 1));
}

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Turns the raw (still encoded) URL path below the preview key into path segments, or undefined if it is not acceptable. */
export function decodeSegments(rawPath: string): string[] | undefined {
  const segments: string[] = [];
  for (const raw of rawPath.split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return undefined;
    }
    // Names starting with a dot cover `.`, `..` and hidden files such as `.env` and `.git`.
    if (!segment || segment.startsWith('.') || /[/\\\0]/.test(segment)) {
      return undefined;
    }
    segments.push(segment);
  }
  return segments;
}

export type Access = { ok: true; file: string } | { ok: false; reason: string };

/**
 * Decides which files one preview may read: the page itself, files of web types in or below its folder, and files
 * outside that folder (but inside `root`) that the page, its styles or its scripts name literally.
 */
export class FileAccess {
  private readonly referenced = new Set<string>();

  private constructor(
    readonly page: string,
    readonly root: string,
    private readonly additional: () => ReadonlySet<string>,
  ) {}

  /** `root` is the folder that URLs are relative to. It is never served as a whole. */
  static async create(page: string, root: string, additional: () => ReadonlySet<string> = () => new Set()): Promise<FileAccess> {
    return new FileAccess(await realpath(page), await realpath(root), additional);
  }

  /** Remembers a file named by a served file. It still has to pass the type, hidden-name and root checks. */
  addReference(file: string): void {
    this.referenced.add(path.normalize(file));
  }

  async resolve(rawPath: string): Promise<Access> {
    const segments = decodeSegments(rawPath);
    if (!segments) {
      return { ok: false, reason: 'hidden or malformed path' };
    }
    const requested = path.join(this.root, ...segments);
    let file: string;
    try {
      file = await realpath(requested);
    } catch {
      return { ok: false, reason: 'not found' };
    }
    if (file === this.page) {
      return { ok: true, file };
    }
    if (!isInside(this.root, file)) {
      return { ok: false, reason: 'links to a file outside the root' };
    }
    // A link can point at a hidden folder although the requested name is harmless.
    if (path.relative(this.root, file).split(path.sep).some((s) => s.startsWith('.'))) {
      return { ok: false, reason: 'hidden file' };
    }
    const extension = path.extname(file).toLowerCase();
    if (!(extension in MIME_TYPES) && !this.additional().has(extension)) {
      return { ok: false, reason: `file type ${extension || '(none)'} is not served, see quickOpenHtml.additionalExtensions` };
    }
    if (!isInside(path.dirname(this.page), file) && !this.referenced.has(requested)) {
      return { ok: false, reason: 'outside the folder of the page and not named by it' };
    }
    return { ok: true, file };
  }
}
