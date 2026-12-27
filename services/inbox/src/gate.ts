import type { SESMail, SESReceipt } from "aws-lambda";

/**
 * Whether SES's verdicts and the envelope let an email in (docs/email.md#security). Only mail
 * SES passed for spam and viruses, relayed by your own forwarding filter, is processed: anyone can
 * send to the receiving address, but only your mailbox can send with your address as the envelope
 * sender and pass SPF for it (DKIM alone is not enough: any domain can sign its own mail). Everything else is refused (and expires with the raw mail).
 */
export type GateResult = { ok: true } | { ok: false; reason: string };

/** `alex+caf_=jobs=in.example.com@gmail.com` and `alex@gmail.com` are the same forwarder. */
export function sameMailbox(address: string, forwarder: string): boolean {
  const split = (a: string) => {
    const at = a.lastIndexOf("@");
    if (at < 1) return null;
    return {
      local: a.slice(0, at).toLowerCase().split("+")[0],
      domain: a.slice(at + 1).toLowerCase(),
    };
  };
  const a = split(address);
  const b = split(forwarder);
  return a !== null && b !== null && a.local === b.local && a.domain === b.domain;
}

export function gate(
  mail: Pick<SESMail, "source">,
  receipt: SESReceipt,
  forwarder: string,
): GateResult {
  if (receipt.spamVerdict.status !== "PASS") return { ok: false, reason: "spam_verdict" };
  if (receipt.virusVerdict.status !== "PASS") return { ok: false, reason: "virus_verdict" };
  if (!sameMailbox(mail.source, forwarder)) return { ok: false, reason: "not_forwarded" };
  // SPF is what ties the envelope sender to your mailbox's servers; a DKIM pass alone proves only
  // that some domain signed the message, so it does not count here.
  if (receipt.spfVerdict.status !== "PASS") return { ok: false, reason: "sender_unauthenticated" };
  return { ok: true };
}
