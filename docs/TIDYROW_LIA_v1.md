# Tidyrow: legitimate interests assessment (LIA) v1

**Status: PROPOSED. Not decided, not legally reviewed.** Legitimate interests is relied on only if the owner adopts this assessment. It is an internal assessment, not legal advice.

Controller: Tidyrow Systems, a sole trader run by Oskar Kwiatek, Edinburgh. Prepared 12 December 2026, rewritten 13 December 2026.

**Timing, recorded as it happened:** part of the data was collected, and 34 e-mails were sent from LINKARO (8 to 10 December 2026), before any assessment existed. This document does not justify those sends after the fact.

Structure follows the ICO three-part test (checked 13 December 2026):
https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/legitimate-interests/how-do-we-apply-legitimate-interests-in-practice/

## Company data and personal data

The UK GDPR covers personal data. The two are treated separately.

| Kind | Examples | Held on 13 December 2026 |
|---|---|---|
| Company data (not personal) | Ltd or LLP name, company number, SIC code, website, website check results | LINKARO: 223 company records, 437 discovery candidates. Company 360: 72 firms |
| Usually not personal | role addresses such as info@ or hello@ of a company | 106 addresses |
| Personal data | addresses that may name a person; free mailboxes; sole trader names, phones and pages; a registered address that is someone's home | 27 addresses that may name a person, 89 at free mail providers; phones and addresses not classified |

Free-text notes exist on 28 LINKARO records and have not been reviewed for names. No special category data or criminal offence data is sought.

---

## Activity A: one first message to a limited company or LLP

### A1. Purpose test

- **Purpose:** tell a company once about a concrete problem on its public website and how Tidyrow could help, then handle the answer.
- **Interest:** winning work for a small business. Direct marketing may be a legitimate interest; it is not automatically one.
- **Benefit to others:** the recipient gets a specific observation about its own website.
- **Other law:** PECR allows e-mail marketing to corporate subscribers. The sender is identified and an opt-out is given.

**Result: passed.**

### A2. Necessity test

- A company name, the public website and one business contact address are needed. Person names, private addresses and private mailboxes are not.
- Less intrusive alternative: waiting for enquiries does not reach businesses that do not know Tidyrow. Post would use the same data at higher cost.
- Less data: where a role address exists, it should be used instead of a named one.

**Result: passed for role and business-domain addresses.**

### A3. Balancing test

| For | Against |
|---|---|
| Data published by the business itself, low sensitivity | The message is unsolicited and the data did not come from the person |
| A company publishing an address can expect an occasional relevant message | A named person may not expect marketing |
| One short message, no automatic second one | The website is scored by software before the message is written |
| No legal or similar effect on anyone | Providers (Google, Brave, IONOS) may process some data outside the UK |
| Objection stops everything, with no conditions | A mistake about company type would reach an individual |

**Safeguards in Company 360:** register evidence of a corporate subscriber, unknown means skipped; free mail providers are not written to; do-not-contact checked before everything else; at most 3 first messages a day, business hours, no automatic retry; sending blocked unless the reply mailbox was read in the last 30 minutes and the privacy notice is published.

**Proposed result:** the interest is not overridden, for corporate subscribers only.

---

## Activity B: holding details of businesses that are not contacted

This covers candidates that do not qualify, have no usable contact, are kept for later, or whose type is unknown (including possible sole traders).

### B1. Purpose test

- **Purpose:** not to check the same business again and again, not to create duplicates, to remember objections and to be able to say where data came from.

**Result: passed.**

### B2. Necessity test

- That purpose needs only: an identity key, company number if any, the outcome, the source and the date.
- It does **not** need a full profile (address, phone, e-mail, social pages, notes).
- **What happens today is more than that:** 437 discovery candidates are kept as full rows (383 without a website, 27 with an unconfirmed site), 59 firms awaiting a contact are kept as full profiles, and the minimal record designed for this (candidate_gate) is empty.

**Result: passed for the minimal record only. Not passed for full profiles.**

### B3. Balancing test

| For | Against |
|---|---|
| A minimal record has little impact and prevents repeated processing | The business does not know the record exists |
| Objections can only be honoured if something is remembered | A full profile of a sole trader kept without end is unexpected |

**Proposed result:** legitimate interests for the minimal record; reduce the full profiles to it (needs the owner's separate consent, nothing has been deleted).

---

## Not covered

- Marketing to sole traders, individuals or recipients of unknown type. No consent is held, so no send.
- **Past LINKARO sends:** of 34 delivered to the mail server, 1 was the owner's own test; of the 33 businesses, 8 had a company number and 25 did not, 10 of them at free mail providers. Whether those 25 were individual subscribers is unknown. Open question for the owner; no follow-up should go to them.

## Update, 13 December 2026

- The owner accepts the direction of the policy conditionally, as the Tidyrow project policy. This is not publication of a privacy notice and not the in-app acceptance.
- Automatic outreach only to clearly classified limited companies and LLPs. Unknown, possible sole trader or ambiguous: no automatic outreach. A free mailbox alone does not qualify.
- The 34 historical LINKARO sends stay recorded as they happened. This assessment does not justify them. No follow-up to a recipient of unknown type until it passes the current classification; DO_NOT_CONTACT overrides everything.
- Company 360 now reads LINKARO's send history and contact holds and will not queue a second first message.

## Review

Review by 12 December 2027, or earlier if the purpose, data, sources or ICO guidance change (guidance is under review after the Data (Use and Access) Act). Retention is set in TIDYROW_RETENTION_POLICY_v1.md.
