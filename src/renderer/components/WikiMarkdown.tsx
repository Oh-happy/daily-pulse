import { useMemo, type ReactNode } from 'react';
import { wikiLinkMatches, wikiResolver, type WikiPageMeta } from '@shared/wiki';
import { parseMarkdownBlocks } from '../lib/markdown-safe';
import { KnowledgeBlocks } from './KnowledgeBlocks';
import { api, ipc, report, useRead } from './ui';

function LocalImage({ src, alt }: { src: string; alt: string }) {
  const data = useRead(() => api.wiki.readAsset(src), [src]);
  return data ? <img className="wiki-image" alt={alt} src={data} /> : <span>[图片 · {alt || src}]</span>;
}
export function WikiMarkdown({
  text,
  pages,
  open
}: {
  text: string;
  pages: WikiPageMeta[];
  open: (target: string) => void;
}) {
  const resolve = wikiResolver(pages);
  // Keep aliases containing pipes out of GFM table splitting. Never inject raw HTML.
  const { blocks, parts, marker } = useMemo(() => {
    const marker = crypto.randomUUID();
    const parts: ({ target: string; label: string } | { src: string; alt: string })[] = [];
    const clean = text.replace(
      /!\[([^\]]*)\]\(([^)\s]+)\)/g,
      (_, alt: string, src: string) => marker + (parts.push({ src, alt }) - 1) + marker
    );
    let cursor = 0,
      result = '';
    for (const m of wikiLinkMatches(clean)) {
      result += clean.slice(cursor, m.offset) + marker + (parts.push(m) - 1) + marker;
      cursor = m.offset + m.length;
    }
    return { blocks: parseMarkdownBlocks(result + clean.slice(cursor)), parts, marker };
  }, [text]);
  function expand(value: string, code = false): ReactNode[] {
    return value.split(marker).map((v, i) => {
      if (i % 2 === 0) return v;
      const part = parts[Number(v)];
      if ('src' in part)
        return code ? '![' + part.alt + '](' + part.src + ')' : <LocalImage key={part.src + i} {...part} />;
      const found = resolve(part.target);
      return (
        <button
          key={i}
          className="wiki-link"
          data-missing={!found}
          title={found?.title ?? '新建 ' + part.target}
          onClick={() => open(part.target)}
        >
          {part.label}
        </button>
      );
    });
  }
  return (
    <KnowledgeBlocks
      blocks={blocks.map((b) =>
        b.type === 'code' ? { ...b, content: expand(b.content, true).join('') } : b
      )}
      renderInline={(tokens, key) =>
        tokens.map((t, i) => {
          const k = key + i;
          if (t.type === 'link')
            return (
              <a
                key={k}
                href={t.href}
                onClick={(e) => {
                  e.preventDefault();
                  void ipc(api.system.openExternal(t.href)).catch(report);
                }}
              >
                {t.text}
              </a>
            );
          if (t.type === 'bold') return <strong key={k}>{expand(t.text)}</strong>;
          if (t.type === 'code') return <code key={k}>{expand(t.text, true)}</code>;
          return <span key={k}>{expand(t.text)}</span>;
        })
      }
    />
  );
}
