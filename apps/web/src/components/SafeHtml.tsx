import { sanitizeHtml } from "./sanitize.ts";

/** The only place the app uses `dangerouslySetInnerHTML`; everything passes through the sanitiser. */
export function SafeHtml({ html, className }: { html: string; className?: string }) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: sanitizeHtml(html) }} />;
}
