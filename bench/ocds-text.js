// Renders an OCDS release as the human-readable notice a bidder sees. Find a Tender's notice pages
// block scripted clients (HTTP 403 from the load balancer), and those pages are themselves generated
// from this same data, so we render it the same way: prose, UK-formatted money and dates, and the
// distractor dates (publication, contract start/end) that make "which date is the deadline" non-trivial.

const money = (v) => (v?.amount == null ? null : `${v.currency === 'GBP' ? '£' : v.currency === 'EUR' ? '€' : `${v.currency ?? ''} `}${Number(v.amount).toLocaleString('en-GB')}`);
const when = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return iso;
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
  const time = d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Europe/London' }).replace(' ', '');
  return /T00:00:00/.test(iso) ? date : `${date}, ${time}`;
};
const addr = (a = {}) => [a.streetAddress, a.locality, a.region, a.postalCode, a.countryName].filter(Boolean).join(', ');
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#\d+|\w+);/g, (m, e) => (e[0] === '#' ? String.fromCodePoint(+e.slice(1)) : ENT[e] ?? m));
const period = (p) => {
  if (!p) return null;
  if (p.startDate) return `${when(p.startDate)} to ${when(p.endDate) ?? 'not stated'}`;
  if (p.durationInDays) return p.durationInDays % 360 === 0 ? `${p.durationInDays / 360} year${p.durationInDays === 360 ? '' : 's'}` : `${p.durationInDays} days`;
  return null;
};
const line = (label, v) => (v == null || v === '' ? null : `${label}\n${v}`);

export function releaseToText(r) {
  const t = r.tender ?? {};
  const buyer = (r.parties ?? []).find((p) => p.roles?.includes('buyer')) ?? r.buyer ?? {};
  const cpvs = [t.classification, ...(t.additionalClassifications ?? []), ...(t.items ?? []).flatMap((i) => [i.classification, ...(i.additionalClassifications ?? [])])]
    .filter((c) => c?.id).map((c) => `${c.id}${c.description ? ` - ${c.description}` : ''}`);
  const places = [...new Set((t.items ?? []).flatMap((i) => (i.deliveryAddresses ?? []).map((a) => a.region ?? addr(a))).filter(Boolean))];
  const criteria = (t.selectionCriteria?.criteria ?? []).filter((c) => c.description?.trim() && c.description.trim() !== '-').map((c) => `- ${[c.type, c.description].filter(Boolean).join(': ')}`);
  const lots = (t.lots ?? []).map((l, i) => [
    `Lot ${l.id ?? i + 1}${l.title ? `. ${l.title}` : ''}`,
    l.description,
    money(l.value) && `Value: ${money(l.value)}${l.value?.amountGross ? '' : ' excluding VAT'}`,
    period(l.contractPeriod) && `Contract term (estimated): ${period(l.contractPeriod)}`,
  ].filter(Boolean).join('\n'));

  return [
    `Notice identifier: ${r.id}`,
    `Procurement identifier (OCID): ${r.ocid}`,
    `Published ${when(r.date)}`,
    `# ${t.title}`,
    line('Description', t.description),
    line('Buyer', [buyer.name, addr(buyer.address)].filter(Boolean).join('\n')),
    line('Total value (estimated)', money(t.value) && `${money(t.value)} excluding VAT`),
    line('Procedure', t.procurementMethodDetails),
    line('Common procurement vocabulary (CPV)', cpvs.join('\n')),
    line('Place of performance', places.join('; ')),
    lots.length ? `## Lots\n${lots.join('\n\n')}` : null,
    line('Contract term (estimated)', period(t.contractPeriod)),
    line('Conditions of participation', criteria.join('\n') || null),
    line('Tender submission deadline', when(t.tenderPeriod?.endDate)),
    line('Submission address', t.submissionMethodDetails ?? t.submissionTerms?.description ?? null),
    line('Enquiry deadline', when(t.enquiryPeriod?.endDate)),
  ].filter(Boolean).join('\n\n').replace(/&(#\d+|\w+);/g, (m) => decode(m));
}
