// Print files: the 3MF that Print Preflight's Export for Printing makes, kept beside a FreeCAD revision.
// This picks what the server takes out of the files somebody chose (the whole <project>-print folder is fine).

/** names: file names -> { tmf, receipts } to send, or { error } in words */
export function pickPrintFiles(names) {
  const tmf = names.filter((n) => /\.3mf$/i.test(n)), receipts = names.filter((n) => n.endsWith('.receipt.json'));
  if (tmf.length !== 1) return { error: tmf.length ? 'Choose one 3MF, with its receipts.' : 'Choose the 3MF too. It is in the <project>-print folder.' };
  if (!receipts.length) return { error: 'Choose the receipt too (.receipt.json). It says which version of the project the 3MF is from.' };
  return { tmf: tmf[0], receipts };
}

/** one line about a revision's print files */
export function printSummary(p) {
  const n = p.parts.length;
  return [`${n} part${n === 1 ? '' : 's'}`, p.layer_height ? `${p.layer_height} mm layers` : null, p.supports ? 'supports on' : null, p.made_from ? `from ${p.made_from.join(', ')}` : null].filter(Boolean).join(' · ');
}
