import { htmlToText } from "@job-agent/ats";
import { EMAIL_TEXT_MAX, InboundEmail } from "@job-agent/core";
import { simpleParser } from "mailparser";

/**
 * Raw MIME to the pipeline's `InboundEmail` (docs/email.md#processing-option-a): the text part, or
 * an HTML-only body converted to text, attachments dropped, nothing rendered. The conversion is
 * ours (`htmlToText`), not mailparser's: its converter uppercases headings, and Greenhouse shows
 * its case-sensitive security code in one. The
 * message id and arrival time are SES's, not the email's own headers.
 */
export async function parseRawEmail(
  raw: Uint8Array | string,
  meta: { messageId: string; receivedAt: string },
): Promise<InboundEmail> {
  const mail = await simpleParser(typeof raw === "string" ? raw : Buffer.from(raw), {
    skipTextToHtml: true,
    skipImageLinks: true,
    skipHtmlToText: true,
  });
  const from = mail.from?.value[0];
  const sent = mail.date !== undefined && !Number.isNaN(mail.date.getTime()) ? mail.date : null;
  // With the conversion skipped, an HTML-only message has an empty `text`.
  const body =
    mail.text !== undefined && mail.text.trim() !== ""
      ? mail.text
      : typeof mail.html === "string"
        ? htmlToText(mail.html)
        : "";
  const text = body.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ");
  return InboundEmail.parse({
    messageId: meta.messageId,
    receivedAt: meta.receivedAt,
    sentAt: sent?.toISOString() ?? null,
    fromAddress: (from?.address ?? "").toLowerCase(),
    fromName: from?.name !== undefined && from.name.trim() !== "" ? from.name.trim() : null,
    subject: (mail.subject ?? "").replace(/\s+/g, " ").trim(),
    text: text.length > EMAIL_TEXT_MAX ? text.slice(0, EMAIL_TEXT_MAX) : text,
  });
}
