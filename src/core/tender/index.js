// Tender Scout: turn any procurement notice page into a schema-validated bid/no-bid brief.
// Pure core (no chrome.*, no DOM): the extension, the benchmark and a future server all share it.

const nullable = (s) => ({ anyOf: [s, { type: 'null' }] });

export const NOTICE_TYPES = ['tender', 'prior_information', 'rfq', 'expression_of_interest', 'contract_award', 'other'];

export const TENDER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_tender', 'notice_type', 'title', 'buyer', 'reference', 'value', 'deadline', 'location', 'cpv_codes', 'eligibility', 'requirements_source', 'summary', 'fit'],
  properties: {
    is_tender: { type: 'boolean', description: 'true only if this page is a public or private procurement notice' },
    notice_type: { type: 'string', enum: NOTICE_TYPES },
    title: { type: 'string', minLength: 3, maxLength: 200, description: 'notice title as written, max 200 chars' },
    buyer: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'country'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 160, description: 'contracting authority / buyer organisation' },
        country: nullable({ type: 'string', pattern: '^[A-Z]{2}$', description: 'ISO 3166-1 alpha-2, e.g. GB, IN, US' }),
      },
    },
    reference: nullable({ type: 'string', maxLength: 80, description: 'notice or procurement reference id' }),
    value: {
      type: 'object',
      additionalProperties: false,
      required: ['amount', 'currency', 'basis'],
      properties: {
        amount: nullable({ type: 'number', minimum: 0, description: 'plain number, no separators; whole contract, excluding VAT when both are given' }),
        currency: nullable({ type: 'string', pattern: '^[A-Z]{3}$', description: 'ISO 4217, e.g. GBP, EUR, INR' }),
        basis: { type: 'string', enum: ['estimated', 'maximum', 'range_upper', 'awarded', 'unknown'] },
      },
    },
    deadline: nullable({ type: 'string', format: 'date', description: 'tender submission deadline, YYYY-MM-DD' }),
    location: nullable({ type: 'string', maxLength: 120, description: 'place of performance' }),
    cpv_codes: { type: 'array', maxItems: 10, items: { type: 'string', pattern: '^\\d{8}(-\\d)?$' }, description: 'CPV codes listed on the page (8 digits, optional check digit), max 10' },
    eligibility: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 200 }, description: 'hard requirements a bidder must meet (certifications, turnover, insurance, experience), max 8, each under 200 chars' },
    requirements_source: { type: 'string', enum: ['listed_on_page', 'in_documents', 'none_stated'], description: 'listed_on_page if eligibility came from this page; in_documents if the page says criteria are in the tender documents/SPD/PSQ; none_stated otherwise' },
    summary: { type: 'string', maxLength: 400, description: 'what the buyer wants, 1-2 sentences, under 400 chars' },
    fit: {
      type: 'object',
      additionalProperties: false,
      required: ['score', 'verdict', 'confidence', 'rationale', 'risks'],
      properties: {
        score: { type: 'integer', minimum: 0, maximum: 100, description: 'fit with the bidder profile, 0-100. HARD CAP: if requirements_source is not "listed_on_page" or value.amount is null, a "bid" scores at most 75' },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: '"high" ONLY if requirements_source is "listed_on_page" AND value.amount is set; otherwise medium or low' },
        verdict: { type: 'string', enum: ['bid', 'consider', 'skip'] },
        rationale: { type: 'string', maxLength: 400, description: 'why, citing the profile and the notice, under 400 chars' },
        risks: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 160 }, description: 'max 5 short risks or blockers' },
      },
    },
  },
};

/** Cross-field rules JSON Schema can't express. Fed back to the model on retry like schema errors. */
export function tenderSemantics(d, { today } = {}) {
  const e = [];
  if (d.value.amount != null && d.value.currency == null) e.push('$.value.currency: required when value.amount is set');
  if (d.value.amount == null && d.value.basis !== 'unknown') e.push('$.value.basis: must be "unknown" when value.amount is null');
  if (!d.is_tender && d.fit.verdict !== 'skip') e.push('$.fit.verdict: must be "skip" when is_tender is false');
  const band = d.fit.verdict === 'bid' ? [60, 100] : d.fit.verdict === 'consider' ? [35, 80] : [0, 50];
  if (d.fit.score < band[0] || d.fit.score > band[1]) e.push(`$.fit.score: ${d.fit.score} is inconsistent with verdict "${d.fit.verdict}" (expected ${band[0]}-${band[1]})`);
  if (d.eligibility.length && d.requirements_source !== 'listed_on_page') e.push('$.requirements_source: must be "listed_on_page" when eligibility lists requirements');
  if (!d.eligibility.length && d.requirements_source === 'listed_on_page') e.push('$.requirements_source: cannot be "listed_on_page" when eligibility is empty');
  // Don't sound sure about a bid you can't fully see: unknown pass/fail criteria or value cap confidence and score.
  const blind = [d.requirements_source !== 'listed_on_page' && 'pass/fail requirements are not on the page', d.value.amount == null && 'the value is not stated'].filter(Boolean);
  if (blind.length && d.fit.confidence === 'high') e.push(`$.fit.confidence: cannot be "high" because ${blind.join(' and ')}`);
  if (blind.length && d.fit.verdict === 'bid' && d.fit.score > 75) e.push(`$.fit.score: ${d.fit.score} is too sure for a bid where ${blind.join(' and ')} (max 75)`);
  if (today && d.deadline && d.notice_type !== 'contract_award' && d.fit.verdict === 'bid' && d.deadline < today) e.push(`$.fit.verdict: deadline ${d.deadline} has passed, cannot be "bid"`);
  return e;
}

export const TENDER_SYSTEM = `You are a bid analyst. You read one web page and return a JSON brief that a bid manager uses to decide in 30 seconds whether to pursue it.
Rules:
- Use only facts on the page. If a field is not stated, return null (or [] for lists). Never guess values, dates or codes.
- amount: the total contract value as a plain number in the notice's own currency. Prefer the value excluding VAT. If a range is given, use the upper bound with basis "range_upper".
- deadline: the date tenders/responses must be submitted by (not the contract start date), as YYYY-MM-DD.
- eligibility: only pass/fail requirements actually written on this page. If the page says they are in the tender documents (SPD, PSQ, ITT), leave eligibility empty and set requirements_source "in_documents".
- HARD RULE (replies that break it are rejected): unless the pass/fail requirements are listed on the page AND the value is stated, confidence must be "medium" or "low" and a "bid" must score 75 or less. Missing value or requirements lower the score and confidence, not the verdict: a notice squarely in the bidder's scope is still "bid". Decide the score after you have filled value and requirements_source. Name what must be checked in risks.
- Score fit only against the bidder profile. Be decisive: "bid" (60-100), "consider" (35-80), "skip" (0-50). Name concrete blockers in risks.
- If the page is not a procurement notice, set is_tender=false, verdict "skip", and keep other fields null/empty where unknown.`;

export const DEFAULT_PROFILE = 'UK-based IT services company, 40 staff, £4m turnover. Strengths: cloud migration, data platforms, software development, managed services. Holds ISO 27001 and Cyber Essentials Plus. Typical contract size £50k-£1.5m. Does not do hardware supply, construction or clinical services.';

const MAX_PAGE_CHARS = 40_000; // ~10k tokens: notices front-load what matters; keeps cost and TTFT low

export function buildTenderPrompt({ url, title, text, profile = DEFAULT_PROFILE, today }) {
  const page = text.length > MAX_PAGE_CHARS ? `${text.slice(0, MAX_PAGE_CHARS)}\n[…truncated]` : text;
  return `Bidder profile: ${profile}\nToday: ${today}\nPage URL: ${url}\nPage title: ${title}\n\n<page>\n${page}\n</page>`;
}
