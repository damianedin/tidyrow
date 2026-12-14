// Tylko odczyt: czy ceny „od” z tidyrow.co.uk zgadzają się z src/pricing/public-policy.ts.
import { PUBLIC_PRICING } from '../dist/pricing/public-policy.js';

const html = await (await fetch(PUBLIC_PRICING.source, { signal: AbortSignal.timeout(30_000) })).text();
const text = html.replace(/<[^>]+>/g, ' ').replace(/&pound;/g, '£').replace(/\s+/g, ' ');
const gbp = (n) => `£${n.toLocaleString('en-GB')}`;
const expected = [
  ['Website', `from ${gbp(PUBLIC_PRICING.website.from)}`],
  ['Custom database', `from ${gbp(PUBLIC_PRICING.database.from)}`],
  ['Automation', `from ${gbp(PUBLIC_PRICING.automation.from)}`],
  ['Extra language', `+${gbp(PUBLIC_PRICING.website.extraLanguage)}`],
];
const missing = expected.filter(([, value]) => !text.includes(value));
for (const [name, value] of expected) console.log(`${missing.some(([n]) => n === name) ? 'BRAK' : 'OK  '}  ${name}: ${value}`);
process.exit(missing.length ? 1 : 0);
