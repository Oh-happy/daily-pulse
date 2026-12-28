export const BROWSER_MAX_TABS = 8;
export const BROWSER_DEFAULT_CAPTURE_CHARS = 6000;
export const BROWSER_MIN_CAPTURE_CHARS = 200;
export const BROWSER_MAX_CAPTURE_CHARS = 12000;
export const BROWSER_FULL_CAPTURE_DEFAULT_CHARS = 40000;
export const BROWSER_FULL_CAPTURE_MAX_CHARS = 50000;

export interface BrowserCaptureOptions {
  fullPage?: boolean;
}

export interface ImportedDocumentCapture {
  filePath: string;
  fileName: string;
  format: 'md' | 'txt' | 'html' | 'docx' | 'pdf';
  title: string;
  excerpt: string;
  charCount: number;
  truncated: boolean;
}

export interface BrowserTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
}

export interface BrowserState {
  tabs: BrowserTab[];
  activeTabId: string | null;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface BrowserCapture {
  url: string;
  title: string;
  excerpt: string;
  truncated: boolean;
}

export type NoteTextSegment =
  | { type: 'text'; text: string }
  | { type: 'url'; text: string; url: string };

/** Split note text into safe React text nodes and HTTP(S) links; no HTML is parsed. */
export function segmentNoteText(text: string): NoteTextSegment[] {
  const result: NoteTextSegment[] = [];
  const matcher = /https?:\/\/[^\s<>\u3000-\u303f\uff00-\uffef]+/gi;
  let last = 0;
  for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
    let url = match[0];
    while (/[.,!?;:，。！？；：]$/.test(url)) url = url.slice(0, -1);
    // Keep closing delimiters outside a link when they are not paired in its URL.
    for (const [opening, closing] of [['(', ')'], ['[', ']']] as const) {
      while (
        url.endsWith(closing) &&
        (url.split(opening).length - 1) < (url.split(closing).length - 1)
      ) {
        url = url.slice(0, -1);
      }
    }
    if (!url) continue;
    if (match.index > last) {
      result.push({ type: 'text', text: text.slice(last, match.index) });
    }
    result.push({ type: 'url', text: url, url });
    last = match.index + url.length;
  }
  if (last < text.length) result.push({ type: 'text', text: text.slice(last) });
  return result.length ? result : [{ type: 'text', text }];
}
