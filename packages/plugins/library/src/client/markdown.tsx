import * as React from 'react';

/** 本地资料库与云端预览共用的轻量 Markdown 渲染（只覆盖标题、列表、代码块、加粗与行内代码）。 */
export function MarkdownDocument({ content }: { content: string }) {
  const rows = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let code: string[] | undefined;
  let list: string[] = [];
  const flushList = () => { if (list.length) { blocks.push(<ul key={`list-${blocks.length}`}>{list.map((item, index) => <li key={index}>{inlineMarkdown(item)}</li>)}</ul>); list = []; } };
  rows.forEach((row, index) => {
    if (/^```/.test(row)) { if (code) { blocks.push(<pre className="md-code" key={`code-${index}`}><code>{code.join('\n')}</code></pre>); code = undefined; } else { flushList(); code = []; } return; }
    if (code) { code.push(row); return; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(row);
    if (heading) { flushList(); const level = heading[1]!.length; blocks.push(React.createElement(`h${level}`, { key: `h-${index}` }, inlineMarkdown(heading[2]!))); return; }
    const bullet = /^[-*+]\s+(.+)$/.exec(row);
    if (bullet) { list.push(bullet[1]!); return; }
    flushList();
    if (/^---+$/.test(row.trim())) blocks.push(<hr key={`hr-${index}`} />);
    else if (row.trim()) blocks.push(<p key={`p-${index}`}>{inlineMarkdown(row)}</p>);
  });
  flushList();
  if (code) blocks.push(<pre className="md-code" key="code-last"><code>{code.join('\n')}</code></pre>);
  return <div className="wd-library-markdown">{blocks}</div>;
}

function inlineMarkdown(value: string) {
  const parts = value.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => part.startsWith('`') ? <code key={index}>{part.slice(1, -1)}</code> : part.startsWith('**') ? <strong key={index}>{part.slice(2, -2)}</strong> : part);
}
