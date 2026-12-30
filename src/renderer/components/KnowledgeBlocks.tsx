import type { ReactNode } from 'react';
import { parseMarkdownBlocks, type InlineToken } from '../lib/markdown-safe';
export function KnowledgeBlocks({
  blocks,
  renderInline
}: {
  blocks: ReturnType<typeof parseMarkdownBlocks>;
  renderInline: (tokens: InlineToken[], key: string) => ReactNode;
}) {
  return (
    <div className="knowledge-prose">
      {blocks.map((block, i) => {
        const k = `b-${i}`;
        if (block.type === 'heading') {
          const Tag = `h${Math.min(6, Math.max(1, block.level))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
          return <Tag key={k}>{renderInline(block.tokens, k)}</Tag>;
        }
        if (block.type === 'paragraph') {
          return (
            <p key={k} className={block.prefix ? 'knowledge-list-item' : undefined}>
              {block.prefix && <span className="knowledge-list-prefix">{block.prefix}</span>}
              {renderInline(block.tokens, k)}
            </p>
          );
        }
        if (block.type === 'hr') {
          return <hr key={k} />;
        }
        if (block.type === 'code') {
          return (
            <pre key={k} className="knowledge-code">
              <code>{block.content}</code>
            </pre>
          );
        }
        if (block.type === 'quote') {
          return (
            <blockquote key={k}>
              <p>{renderInline(block.tokens, `${k}-q`)}</p>
            </blockquote>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={k} className="knowledge-table-wrap">
              <table>
                <thead>
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th key={`${k}-th-${hi}`} style={{ textAlign: block.alignments[hi] ?? 'left' }}>
                        {renderInline(h, `${k}-th-${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={`${k}-tr-${ri}`}>
                      {row.map((cell, ci) => (
                        <td key={`${k}-td-${ri}-${ci}`} style={{ textAlign: block.alignments[ci] ?? 'left' }}>
                          {renderInline(cell, `${k}-td-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}
