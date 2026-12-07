import katex from 'katex';
import { Fragment, useMemo, type ReactNode } from 'react';

export function TeX({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = useMemo(() => katex.renderToString(tex, { throwOnError: false, displayMode: display, strict: false }), [tex, display]);
  return <span className={display ? 'tex-block' : 'tex'} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** **bold**, *italic* and `code` inside a plain text run. */
function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${keyBase}-${i++}`;
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A line of text that may contain $inline math$. */
function line(text: string, k: string): ReactNode[] {
  const parts = text.split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g);
  return parts.map((p, i) => {
    if (p.startsWith('$$') && p.endsWith('$$') && p.length > 4) return <TeX key={`${k}m${i}`} tex={p.slice(2, -2)} display />;
    if (p.startsWith('$') && p.endsWith('$') && p.length > 2) return <TeX key={`${k}m${i}`} tex={p.slice(1, -1)} />;
    return <Fragment key={`${k}t${i}`}>{inline(p, `${k}t${i}`)}</Fragment>;
  });
}

/** Small Markdown-ish renderer: paragraphs, bullet lists, bold/italic and $math$. */
export function RichText({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.split('\n');
  let list: string[] = [];
  const flush = (i: number) => {
    if (list.length) {
      blocks.push(
        <ul key={`ul${i}`}>
          {list.map((l, j) => (
            <li key={j}>{line(l, `l${i}-${j}`)}</li>
          ))}
        </ul>,
      );
      list = [];
    }
  };
  lines.forEach((l, i) => {
    const m = l.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (m) list.push(m[1]);
    else {
      flush(i);
      if (l.trim()) {
        const h = l.match(/^#{1,4}\s+(.*)$/);
        blocks.push(h ? <p key={i} className="rt-h">{line(h[1], `p${i}`)}</p> : <p key={i}>{line(l, `p${i}`)}</p>);
      }
    }
  });
  flush(lines.length);
  return <div className={`rich ${className ?? ''}`}>{blocks}</div>;
}

export function InlineRich({ text }: { text: string }) {
  return <>{line(text, 'i')}</>;
}
