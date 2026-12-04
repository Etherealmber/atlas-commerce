/** Local inline SVG: works offline in browsers and Android WebView without an image decoder or network. */
export function DefaultAvatar({ className = '' }: { className?: string }) {
  return <svg className={className} viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true" focusable="false">
    <circle cx="32" cy="32" r="32" fill="#dce5ec" />
    <path d="M5 56c4-10 13-15 27-15s23 5 27 15a32 32 0 0 1-54 0" fill="#f8fafc" />
    <path d="M25 38h14v8c0 4-3 6-7 6s-7-2-7-6z" fill="#df9e87" />
    <path d="M18 23c0-11 6-16 14-16 10 0 15 6 15 16v8c0 9-7 15-15 15s-14-6-14-15z" fill="#efb7a1" />
    <path d="M18 28c-3-4-4-12-1-17 2-3 4-2 6-1 2-5 7-6 12-5 9 1 15 5 13 15 3 4 1 10-2 13l-2-11c-10 1-18-2-24-7z" fill="#253449" />
  </svg>;
}
