# Building Health Score: Blockers to Completion

| | |
|---|---|
| Purpose | Show management what stands between the current demo and a production release |
| Status | Draft for review |
| Based on | The code on branch `email-send-demo`, the deploy branch `dev`, and `ARCHITECTURE.md` (the full technical plan) |
| Team | Kendall Stout (Project Lead), Thomas George (Lead Overseer), Alex Thomas (Developer) |

**How to read this.** "Blocks" says what each item stops. Time estimates are rough engineering estimates from `ARCHITECTURE.md`, not commitments, and they assume the decisions and access arrive first. Items marked **[confirm]** are facts that could not be verified from the code.

---

## 1. Bottom line

The product works as a demo. All three parts (Condo & HOA Risk, Property Intelligence, Home Financing) run end to end, 96 automated tests pass, and the email assistant can draft an email, "send" it, and read a lender's reply. It cannot yet go to real users or handle real customer data.

The 32 blockers fall into four groups:

| Group | Count | Who can unblock |
|---|---|---|
| A. Decisions | 8 | Management |
| B. Access, accounts and purchases | 7 | Management, IT, AWS admin |
| C. Legal and compliance | 4 | Counsel |
| D. Engineering and data | 13 | Dev team, once A to C are settled |

The longest item is the engineering foundation (sign-in, database, secure AWS setup): about 6 to 8 weeks. Real email sending can only be built after it.

**What is needed from management first:**

1. Decide whether production will handle real borrower data and real association documents (A2).
2. Approve a paid AI plan or Amazon Bedrock (A3, B4).
3. Provide a domain for sending email (B1) and access to the AWS accounts (B2).
4. Name an owner for legal and compliance review (C1 to C4) and a DevOps or security reviewer (B6).
5. Agree what "complete" means for the first release (A1).
6. Approve a monthly budget range (A6).

---

## 2. Where things stand

| Area | Status | Notes |
|---|---|---|
| Condo & HOA Risk | Working with demo data | Reads document packages, checks each fact against a page citation, inspects photos, forecasts special assessments, scores the building. Uses fictional buildings and synthetic training data. |
| Property Intelligence | Working with live public data | Any US address: flood, hazards, crime, schools, amenities, noise, housing, scored for buyer fit. |
| Home Financing | Working | Pre-approval calculator, lender search from public lending data, Loan Estimate comparison with PDF reading, AI assistant. |
| Email follow-up (draft, paste a reply, open in your own mail app) | Built, not on `dev` yet | Committed on branch `email-agent`. |
| Email assistant demo (draft, confirm, background send, simulated lender reply read automatically) | Built and tested, nothing delivered | Uncommitted on branch `email-send-demo`. |
| Deployed environment | One dev server on AWS | Deploys from `dev` through GitHub Actions. No staging or production. |
| Testing | 96 automated tests, live browser runs with the AI | No load, security or accessibility testing yet. |

---

## 3. Blockers

### A. Decisions needed from management

| # | Decision | What it blocks | Notes |
|---|---|---|---|
| A1 | What "complete" means: which products ship first, and for whom (lenders and insurers, or buyers and agents) | Planning and what gets hardened first | Suggestion: pick one audience for release 1. Property Intelligence uses only addresses and public data, so it carries the least data risk. The condo product needs real documents. |
| A2 | Will production handle real borrower data or real association documents? | Legal scope, AI provider, security level, sign-in design | Changes almost every other item. If the first release uses public data only, it is much smaller. |
| A3 | Which AI provider for production: paid Google Gemini or Amazon Bedrock | Using real data, request volume | The free tier is for testing. Google may use prompts on it **[confirm current terms]**, and limits are low (third-party tests report about 500 requests a day). Bedrock keeps data inside our AWS account. |
| A4 | How emails reach lenders | Real email sending | Decided: send from a company domain with the buyer's address as Reply-To. Needs sign-off that lenders will see a company sender, not the buyer's own address. The alternative (send from the buyer's own Gmail or Outlook) adds Google app verification and possible Microsoft admin approval. |
| A5 | Tenant model: does each customer organization see only its own data, or is there one shared pool with per-user history | Database design, sign-in roles | Per-organization separation is safer. Decide before the database is built. |
| A6 | Uptime target, recovery target and monthly budget | Whether we need two availability zones, a standby database and backups | Indicative AWS cost before AI usage: about $50 to $90 a month for dev and $180 to $260 a month for production. These are estimates to validate in the AWS Pricing Calculator. |
| A7 | How long to keep searches, uploaded documents and emails | Privacy notice, automatic deletion | A proposal is in `ARCHITECTURE.md` section 9.2. |
| A8 | Owners: who approves AI behavior changes (prompts and models), and who maintains the lending rules (yearly loan limits, rates) | Governance, accuracy of estimates | Name one person for each. |

### B. Access, accounts and purchases

| # | Item | What it blocks | Who unblocks | Notes |
|---|---|---|---|---|
| B1 | A domain for sending and receiving email (we do not have one) | Real sending, receiving lender replies automatically | IT or whoever owns DNS | Needed to verify the domain with Amazon SES, publish the email security records (SPF, DKIM, DMARC) and receive replies (MX record). |
| B2 | AWS accounts and permissions for dev, staging and production | The production AWS setup (D3) | AWS admin or IT | The current dev server was set up by hand and is not defined in code, so it cannot be reviewed or rebuilt. **[confirm who owns it]** |
| B3 | Amazon SES production access | Sending to anyone other than verified test addresses | AWS, after B1 | New SES accounts start in a sandbox. Request approval once the domain is ready. Approval time varies. |
| B4 | A paid AI plan: Gemini billing, or Bedrock enabled in our AWS account | Real data, usage above the free limits | Budget owner or AWS admin | See A3. |
| B5 | A free FBI Crime Data API key, and a decision on OpenStreetMap | Reliable crime, noise and errand data | Dev team plus a decision | Crime data currently falls back to an unofficial backend. The free OpenStreetMap servers go down at times and broke new property searches on dev (a fix is on `dev`). Options: accept occasional gaps, host our own, or pay a provider. |
| B6 | DevOps, security and compliance help | The production AWS setup and a security review | Management | As listed, the team has one developer and no named DevOps, security or compliance reviewer. **[confirm whether IT can provide this]** |
| B7 | Only if we later send from buyers' own mailboxes: Google app verification and a Microsoft app registration. Only if we want in-app license checks: an NMLS B2B Access subscription. | Not needed for release 1 | Management | Listed so they are not a surprise later. |

### C. Legal and compliance

This needs counsel. Nothing here is legal advice.

| # | Item | What it blocks | Notes |
|---|---|---|---|
| C1 | Fair housing and fair lending review, including how the condo risk scores may be used | Any use of scores in lending or insurance decisions | If scores inform credit or insurance decisions, expect model governance requirements. The app already avoids demographic data and filters "good or bad neighborhood" language. |
| C2 | Consumer financial privacy (for example GLBA and state laws) | Storing real borrower data | Privacy notice, consent, retention and deletion, and a data processing agreement with the AI provider. |
| C3 | Rules for sending email on a consumer's behalf | Real email sending | Disclosures, consent, labeling AI-drafted messages, handling bounces and complaints. |
| C4 | Third-party terms | Public launch | Google API terms, NMLS terms (no automated lookups), OpenStreetMap usage policy, FBI data terms. |

### D. Engineering and data

**Foundation (blocks any real data and real email). About 6 to 8 weeks together.**

| # | Work | Why it blocks | Detail |
|---|---|---|---|
| D1 | Real user sign-in, replacing the single shared passphrase | Real data and real email | Today anyone with the passphrase sees every building and every recent search, and the code ships with a known default passphrase. An email-sending agent behind a shared passphrase would let anyone send mail from our domain. Plan: Amazon Cognito with Google and Microsoft sign-in. |
| D2 | A database and file storage, with backups | Real data, several users | All data is files on one server's disk, and no backup is defined in the code **[confirm]**. Plan: PostgreSQL on RDS and S3. |
| D3 | The production AWS setup built as code, with automated tests before every deploy, separate environments and rollback | Safe releases | Today a deploy copies files onto the server and restarts it. The pipeline runs no tests and cannot roll back. |
| D4 | Monitoring, health checks and alerts | Running it responsibly | None exist. |
| D5 | Security hardening | Real users | Secure cookies, security headers, request limits on AI endpoints, secrets in a managed store, encryption, an audit log, dependency scanning and security testing. |

**Email to real lenders (after D1 to D3, B1 and B3). About 1 to 2 weeks.**

| # | Work | Why it blocks | Detail |
|---|---|---|---|
| D6 | Real sending through Amazon SES | Delivering email | Bounce and complaint handling, recipient checks, per-user limits, a kill switch. |
| D7 | Receiving lender replies automatically | The reply half of the flow | A reply address per conversation on our domain, spam and phishing filtering, forwarding to the buyer. |
| D8 | Removing the demo-only shortcuts | Going live | The demo accepts any address and uses a simulated lender. The app deliberately refuses to start in any other mail mode, so this is planned work, not a setting. |

**Scale and quality. About 4 to 6 weeks.**

| # | Work | Why it blocks | Detail |
|---|---|---|---|
| D9 | A background job queue for long analyses | Several users at once | A property report takes about 100 seconds because its data calls run one after another. Condo analysis runs inside a web request, and only one can run at a time. |
| D10 | AI quality controls: pinned model versions and a test set of expected answers | Trusting AI output over time | The model name is a moving alias that can change behavior without a code change, and there is no automated accuracy test. |

**Data and model**

| # | Work | Why it blocks | Detail |
|---|---|---|---|
| D11 | The condo risk model is trained on synthetic data | Using condo scores for real decisions | It needs real labeled outcomes to validate before anyone relies on it. |
| D12 | Lending rules and rates are maintained by hand in a file | Accurate estimates | The market rate (7.21%, a weekly average) and the 2027 loan limits need checking against official sources and refreshing on a schedule. The rules are dated 2026-12-08. Needs an owner (A8). |
| D13 | Limits of the public lending data | Product expectations | It is published yearly, so there are no live rates. It has no loan officer emails, so users must supply lender addresses. Connecticut counties are missing. |

### E. Quality gaps

- No load, security (penetration) or accessibility testing yet.
- No staging environment.
- Automated tests use mocked outside services. Live checks with the AI were run by hand.
- The architecture review in `ARCHITECTURE.md` is a self-assessment, not an official AWS Well-Architected review.

### F. Ready but not shipped (not blockers, but they need review and merge)

- The email follow-up assistant and `ARCHITECTURE.md` are committed on `email-agent`, not merged into `dev`.
- The email assistant demo is uncommitted on `email-send-demo`.
- The three property reports that failed before the OpenStreetMap fix still show the gap until each is opened and refreshed. **[confirm the dev deployment of the fix succeeded]**
- Ten places in the app and three in the README still say the AI is "local" or that data never leaves the machine. With Gemini that is false. Fix before showing this to anyone outside the team.
- The dev site passphrase has been shared in plain text. Rotate it, along with any API keys that were shared.

---

## 4. Suggested order of work

| Step | Work | Needs | Rough time |
|---|---|---|---|
| 0 | Decisions A1 to A3 and A8. Start B1, B2 and the legal review (C1). | Management | Now, in parallel |
| 1 | Quick wins that need no approvals: correct the "local AI" wording, fail safely on a missing passphrase, add a health check, run tests before every deploy, set up backups and budget alerts, move secrets to a managed store, pin the AI model, limit AI requests | Dev team | 1 to 2 weeks |
| 2 | Foundation: D1 to D5 | A2, A5, B2, B6 | 6 to 8 weeks |
| 3 | Real email: D6 to D8 | Step 2, B1, B3, C3 | 1 to 2 weeks |
| 4 | Scale and AI quality: D9, D10 | Step 2 | 4 to 6 weeks |
| 5 | Go-live checks: legal sign-off, privacy notice, a restore test, a security test | C1 to C4 | Before launch |

Worked in order, this is roughly 3 to 4 months. A smaller first release is possible if A1 and A2 narrow the scope, and the estimate can be redone once those are decided.

---

## 5. What happens if these stay open

- Real email cannot be turned on. The email feature stays a demo.
- Real customer data cannot be used safely, because anyone with the passphrase sees everything and nothing is backed up.
- Demos depend on free services (the free AI tier and free map servers) that can throttle or fail at any time.
- A single server failure could lose all saved data.

---

## 6. Facts to confirm

- Who owns the AWS account and the dev server, and whether disk snapshots exist and the volume is encrypted.
- How TLS (HTTPS) is terminated for the dev domain, and whether any GPU server from the earlier local-AI setup is still running and costing money.
- Google's current terms for prompts sent on the free Gemini tier.
- The AWS region to use for SES, and its inbound email support there.
- Whether the latest `dev` deployment succeeded.

For the full technical plan, risks and roadmap, see `ARCHITECTURE.md`.
