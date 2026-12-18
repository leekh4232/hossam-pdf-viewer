// PDF addresses as the background, the popup and the viewer see them.

/** Where an address points: this computer (file://), the web (http, https), or neither. */
export function sourceKind(url: string): 'file' | 'web' | null {
  if (!URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  return protocol === 'file:' ? 'file' : protocol === 'http:' || protocol === 'https:' ? 'web' : null;
}

/** True when the address is a file or web address whose path ends in .pdf (any case). */
export function isPdfUrl(url: string): boolean {
  return sourceKind(url) !== null && /\.pdf$/i.test(decode(new URL(url).pathname));
}

/** The name shown for a document opened from an address: the last part of its path, else the host. */
export function fileNameFromUrl(url: string): string {
  const { hostname, pathname } = new URL(url);
  return decode(pathname).split('/').filter(Boolean).pop() || hostname || url;
}

/** The optional host permission that lets the viewer read this site, e.g. `https://example.org/*`. */
export function originPattern(url: string): string {
  return `${new URL(url).origin}/*`;
}

/** The viewer page address that opens `file`. */
export function viewerHref(viewer: string, file: string): string {
  return `${viewer}?file=${encodeURIComponent(file)}`;
}

/** The extension's page in chrome://extensions, where 「파일 URL에 대한 액세스 허용」 is turned on. */
export function extensionSettingsUrl(id: string): string {
  return `chrome://extensions/?id=${id}`;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
