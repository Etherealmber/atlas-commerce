import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Markdown is parsed without raw HTML or external images; only safe links are allowed. */
export function AgentMarkdown({ text }: { text: string }) {
  return <div className="agent-markdown" data-no-i18n dir="auto"><ReactMarkdown remarkPlugins={[remarkGfm]}
    urlTransform={url => /^(https?:\/\/|#|\/(?!\/))/i.test(url.trim()) ? url.trim() : ''}
    components={{ table: ({ children }) => <div className="agent-markdown-table-scroll" role="region" aria-label="Tableau de la réponse, défilement horizontal si nécessaire" tabIndex={0}><table>{children}</table></div>, a: ({ href, children }) => href ? <a href={href} target={/^https?:/i.test(href) ? '_blank' : undefined} rel="noopener noreferrer">{children}</a> : <span>{children}</span>, img: ({ alt }) => <span>{alt || 'Image non affichée'}</span> }}
  >{text.replace(/【\d+(?:†[^】]*)?】|\[\d+†[^\]]+\]/g, '').replace(/<br\s*\/?\s*>/gi, ' · ')}</ReactMarkdown></div>;
}
