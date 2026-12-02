// Invoice numbering for new invoices (routes/public.ts withInvoiceNumber).

// "INV-0041" -> { prefix: "INV-", digits: "0041" }; null when it does not end in a number
export function splitInvoiceNumber(v: string): { prefix: string; digits: string } | null {
  const m = /^(.*?)(\d+)$/.exec(v);
  return m ? { prefix: m[1], digits: m[2] } : null;
}

// The number after the given ones that share the prefix, padded like the
// latest: "INV-0041" -> "INV-0042", "INV-ACME-0999" -> "INV-ACME-1000".
export function nextInvoiceNumber(latest: string | null, highest: string | null): string {
  const parts = latest ? splitInvoiceNumber(latest) : null;
  if (!parts) return 'INV-0001';
  const next = (BigInt(highest ?? parts.digits) + 1n).toString();
  return parts.prefix + next.padStart(parts.digits.length, '0');
}
