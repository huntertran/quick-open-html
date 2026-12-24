import path from 'node:path';

const PATTERNS: Readonly<Record<string, readonly RegExp[]>> = {
  html: [
    /\b(?:src|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi,
    /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
  ],
  css: [/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]+))\s*\)/gi, /@import\s+(?:"([^"]*)"|'([^']*)')/gi],
  js: [/\b(?:from|import)\s*\(?\s*(?:"([^"\n]*)"|'([^'\n]*)')/g],
};

const KINDS: Readonly<Record<string, readonly string[]>> = {
  '.html': ['html', 'css', 'js'],
  '.htm': ['html', 'css', 'js'],
  '.svg': ['html', 'css'],
  '.css': ['css'],
  '.js': ['js'],
  '.mjs': ['js'],
};

export function hasReferences(file: string): boolean {
  return path.extname(file).toLowerCase() in KINDS;
}

/** Absolute paths of the local files that the text of `file` names with a relative URL. */
export function findReferences(file: string, text: string): string[] {
  const found = new Set<string>();
  for (const kind of KINDS[path.extname(file).toLowerCase()] ?? []) {
    for (const pattern of PATTERNS[kind]) {
      for (const match of text.matchAll(pattern)) {
        const value = match[1] ?? match[2] ?? match[3] ?? '';
        const urls = pattern.source.includes('srcset') ? value.split(',').map((c) => c.trim().split(/\s+/)[0]) : [value];
        for (const url of urls) {
          const resolved = resolveReference(file, url.trim());
          if (resolved) {
            found.add(resolved);
          }
        }
      }
    }
  }
  return [...found];
}

function resolveReference(file: string, url: string): string | undefined {
  // Skip absolute URLs (`https:`, `data:`, `//host`), root-absolute paths and pure fragments.
  if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(url)) {
    return undefined;
  }
  try {
    return path.join(path.dirname(file), decodeURIComponent(url.replace(/[?#].*$/, '').replaceAll('&amp;', '&')));
  } catch {
    return undefined;
  }
}
