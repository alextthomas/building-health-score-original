# Building Health Score: Tech Stack and Architecture Plan

Reviewed against the [AWS Well-Architected Framework](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html) (six pillars) and the AWS AI lenses: Responsible AI, Machine Learning and Generative AI ([announcement](https://aws.amazon.com/blogs/architecture/architecting-for-ai-excellence-aws-launches-three-well-architected-lenses-at-reinvent-2025/)).

| | |
|---|---|
| Status | Draft v0.1 for team review |
| Based on | The code on the `email-agent` branch (includes the Home financing work) and the deploy workflow on `dev` |
| Owner | TBD |
| Scope | The whole application: Condo & HOA Risk, Property Intelligence, Home financing (calculator, lender search, offer comparison, email follow-up, assistant) |

**How to read this document**

- **As built** means what is in the repository today. **Target** means a proposal.
- Anything I could not confirm from the repository is marked **[confirm]**. These are mostly facts about the deployed AWS environment.
- SLO, capacity and cost figures are **proposed placeholders** for the team to confirm. Cost numbers are order of magnitude; build the real ones in the AWS Pricing Calculator before committing.
- Risk ratings are High, Medium or Low. This is a self-assessment against the framework's best practices. It is not an official AWS Well-Architected Tool review. Section 11 suggests running that tool with this document as the input.

---

## 1. Executive summary

**What the application is.** One FastAPI service and one React single-page app that together provide three products:

1. **Condo & HOA Risk:** reads an association's PDF package, verifies every extracted fact against a citation, inspects photos, forecasts special assessments and scores the building.
2. **Property Intelligence:** takes an address, pulls public records (flood, hazards, crime, schools, amenities, noise, housing) and scores fit for a buyer.
3. **Home financing:** a pre-approval calculator, a lender search from public HMDA data, a Loan Estimate comparison, lender follow-up emails and an AI assistant.

**Where it stands.** A well-tested proof of concept (70 automated tests) running on a single EC2 instance. State lives on that instance's disk, access is controlled by one shared passphrase, and GitHub Actions deploys the `dev` branch.

**What is already good and should be kept:**

- The lending math and scoring are deterministic code. The AI explains and extracts; it never computes a number.
- AI output is checked in code: condo facts need a verified citation, Loan Estimate and lender-reply numbers must appear in the source text, and drafted emails may only contain figures from the buyer's own offer.
- The app degrades gracefully. Public data sources return an "unavailable" status instead of failing the report, stale cache is used when a source is down, and the app falls back to cached demo results when no AI is available.
- Deploys use a GitHub OIDC role (no long-lived AWS keys), SSH is closed except for the runner's IP during a deploy, and the host key is pinned.
- Moving from a local GPU model to the Gemini API removed the largest cost item.

**Main gaps, in priority order:**

| # | Gap | Pillar |
|---|---|---|
| 1 | No user identity. One shared passphrase (default `compass`) and no tenant isolation: every signed-in user can open every building and see every recent property search. | Security |
| 2 | All state is on one disk on one instance in one AZ, with one app process. No backup is defined in the repository. | Reliability |
| 3 | No infrastructure as code, no staging, and deploys overwrite files in place with no test gate and no rollback. | Operational Excellence |
| 4 | No health endpoint, metrics, alarms or tracing. | Operational Excellence |
| 5 | The AI path is not ready for real borrower data: free-tier terms, an unpinned model alias, no evaluation set, no rate limits on AI endpoints. | Security, Responsible AI |
| 6 | **The interface and README make privacy claims that are false when Gemini is the backend.** The footer says condo documents never leave the network, several screens say "local AI", and the README says no document data leaves the machine. With Gemini, document text, photos, PDFs and lender replies are sent to Google. | Responsible AI (transparency), Security |
| 7 | Long AI work runs inside web requests behind a global lock; the property report runs its 7 data calls one after another (about 100 s). | Performance, Reliability |
| 8 | Session cookie lacks the `Secure` flag; no HSTS, CSP or WAF. | Security |
| 9 | Code and runtime data are mixed in git (207 tracked data files). | Operational Excellence |

**Recommendation.** Move in phases (details in Section 10):

- **Phase 0, 1 to 2 weeks, on the current instance:** close the cheap gaps (fail-closed config, health endpoint, CI test gate, backups, budgets, secrets in SSM, pinned model, rate limits).
- **Phase 1, 6 to 8 weeks, production foundation:** containers on ECS Fargate behind an ALB with WAF, Cognito for identity, RDS PostgreSQL plus S3 for data, infrastructure as code, CloudWatch observability, and a CI/CD pipeline with rollback.
- **Phase 2, 4 to 6 weeks, scale and AI maturity:** a job queue and workers, evaluation pipeline, optional Amazon Bedrock backend, load testing and cost tuning.
- **Phase 3, as needed:** CloudFront, multi-region recovery, mailbox integration, NMLS B2B Access.

Indicative run cost for the Phase 1 production design is about $180 to $260 per month before AI usage, and about $50 to $90 per month for a development environment (Section 7.5).

---

## 2. Context and drivers

### 2.1 Users and use cases

| User | Product | What they do | Data they bring |
|---|---|---|---|
| Lender or insurer analyst | Condo & HOA Risk | Reviews a building's health score and the evidence behind it | Association PDFs and photos (synthetic demo data today; confidential if real) |
| Home buyer or agent | Property Intelligence | Researches an address before buying | A street address |
| Home buyer | Home financing | Estimates pre-approval, finds lenders, compares Loan Estimates, emails lenders | Income, debts, credit score range, Loan Estimate PDFs, lender emails |

### 2.2 Workload characteristics

- **Low and bursty traffic.** A few to tens of concurrent users; demo and pilot usage.
- **Read-heavy, compute-light on our side.** The lending engine and scoring are fast. Wall-clock time is dominated by external calls (public data APIs, the AI provider).
- **Long-running requests.** A property report takes about 100 s and a condo analysis about 13 s to a few minutes, streamed to the browser over Server-Sent Events (SSE).
- **Outbound-heavy.** Every report calls 7 public data services; lender search makes 60 or more HMDA calls on a cold county.
- **Mostly stateless computation with small state.** The whole data directory is under 5 MB today.

### 2.3 Data classification

| Class | Examples | Where it lives today |
|---|---|---|
| Public | Census, FEMA, FBI, NCES, OSM, HMDA responses | Disk cache (`data/property_cache`) |
| Internal | Analysis results, model files, model card | `data/results`, `data/model` |
| Confidential (when real) | Association PDFs and photos, lender documents | `data/packages` (synthetic today) |
| Personal and financial | Buyer income and debts, offers, lender emails and conversation log, buyer name | Browser `localStorage` only; transiently sent to the server and to the AI provider when used |
| Personal (indirect) | Addresses a user researched | `data/property_results`, visible to every signed-in user via the "recent" list |
| Secrets | `GEMINI_API_KEY`, `FBI_API_KEY`, passphrase, SSH deploy key | Environment variables, `.env` (gitignored), GitHub secrets |

### 2.4 Compliance considerations

These need review by counsel before real consumer data is handled. They are listed so the architecture leaves room for them.

- **Fair housing and fair lending.** The app already avoids demographic data and filters "good or bad neighborhood" language. If outputs ever inform credit or insurance decisions, expect model-governance and adverse-action obligations.
- **Consumer financial privacy** (for example GLBA and state privacy laws) once real borrower data is stored or processed server-side.
- **Third-party terms.** Google API terms for Gemini and for any Gmail access ([restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)), the NMLS Consumer Access terms (no automated lookups without [B2B Access](https://mortgage.nationwidelicensingsystem.org/about/Pages/NMLSB2BAccess.aspx)), the OpenStreetMap Overpass usage policy, and the FBI data terms.

### 2.5 Non-functional targets (proposed)

| Quality | Dev | Production (proposed) | Today |
|---|---|---|---|
| Availability | Best effort | 99.5% at launch, 99.9% after Phase 1 is stable | Single instance, no measurement |
| Recovery point (RPO) | 24 h | 5 min (RDS point-in-time recovery) | Not defined |
| Recovery time (RTO) | 1 day | 1 h with IaC rebuild | Not defined |
| Calculator latency | n/a | p95 under 500 ms | Not measured |
| Property report | n/a | p95 at most 30 s | About 100 s (Gemini), about 430 s with a local 7B model |
| Condo analysis (6 documents) | n/a | p95 at most 60 s | About 13 s in one live run with Gemini (one package; not a load measurement) |
| Assistant reply | n/a | p95 at most 15 s | 3 to 9 s measured |
| Concurrency | 5 | 50 concurrent users (assumed) | One analysis at a time |
| Data retention | 30 days | Per Section 9.2 | Indefinite |

### 2.6 Assumptions and constraints

- Production users are outside home buyers and agents, mixed Gmail and Outlook (decided during the email-agent work).
- Cost is a constraint. The team moved off GPU instances for that reason.
- The deployed `dev` environment is `https://building-health.dev.iinerds.com` in `us-east-1`.
- The AI provider is currently the Gemini API (free tier). A local Ollama backend still exists in code.

---

## 3. Architecture as built

### 3.1 System diagram

```mermaid
flowchart LR
  user(["Browser: React SPA<br/>localStorage keeps calculator inputs,<br/>offers and the email conversation log"])
  app["EC2 instance<br/>uvicorn + FastAPI<br/>serves the SPA and /api"]
  disk[("Instance disk: data/<br/>PDFs, results, caches, model files")]
  gem["Google Gemini API<br/>text, vision, embeddings"]
  pub["Public data APIs<br/>Census, FEMA, FBI CDE, NCES,<br/>OpenStreetMap, ACS, HMDA"]
  gh["GitHub Actions<br/>OIDC role + temporary SSH"]
  user -->|"HTTPS (TLS termination point: confirm)"| app
  app --> disk
  app -->|"API key"| gem
  app --> pub
  gh -->|"rsync + systemd restart"| app
```

### 3.2 Components

| Component | Implementation | Notes |
|---|---|---|
| Web UI | React 19, Vite, TypeScript, Tailwind v4, Radix UI, TanStack Query, hash routing, Recharts, react-leaflet, Framer Motion | Built to `web_dist/` and served by FastAPI. Single JS chunk of about 1.5 MB (about 470 KB gzip). |
| API | FastAPI on one uvicorn process, Python 3.12, Pydantic v2, httpx | Sync routes run in the thread pool. SSE for progress. 27 routes (Appendix A). |
| Condo pipeline | PyMuPDF text extraction, LLM fact extraction with citation verification, vision model for photos, LightGBM special-assessment model, deterministic scoring | Documents processed one after another. |
| Property pipeline | Seven public-data adapters, deterministic scoring, AI buyer brief | Adapters run sequentially. Each returns an envelope with status, source and timestamp. |
| Financing engine | Python underwriting engine (`app/mortgage`), HMDA lender finder, offer comparison, Loan Estimate reader, follow-up email drafting and reply analysis | Rules in `rules.json`. County list bundled from Census TIGERweb. |
| AI client | `app/llm.py` with two backends, `ollama` and `gemini`, chosen by `BHS_LLM_BACKEND` | Gemini function calling for the assistant. Retries on 429 and 503. |
| Auth | Shared passphrase, HMAC cookie `bhs`, per-process random secret | Sessions end on every restart. |
| Storage | Files under `data/` | No database. |
| Deployment | GitHub Actions to EC2: build frontend, assume an IAM role by OIDC, open SSH to the runner IP, rsync, `uv sync --frozen`, restart the `building-health` systemd service, poll `/api/status`, close SSH | Region `us-east-1`. App directory `/home/ubuntu/building-health`. |

### 3.3 Key flows

**Property report**
1. Browser posts the address to `/api/property/lookup`. The server geocodes it (Census) and returns a report id.
2. Browser opens an SSE stream on `/api/property/{id}/analyze`.
3. The server calls flood, hazards, crime, schools, amenities, environment and housing in sequence, each with disk caching (30-day TTL) and a stale-cache fallback.
4. Deterministic scoring builds sections and a fit score. The AI writes a brief from the facts. The result is saved as JSON.

**Condo analysis**
1. Documents are read page by page. The LLM extracts facts with quoted evidence. Code verifies each quote against the page text.
2. Photos go to a vision model. A LightGBM model forecasts special-assessment probability. A deterministic function computes the score.
3. Pages are embedded for "ask the documents" (vectors stored in JSON, cosine similarity in memory).

**Home financing**
1. The browser sends form inputs to `/api/mortgage/preapproval`, which runs the deterministic engine. Nothing is stored server-side.
2. Lender search calls the HMDA data browser API per county and caches the results.
3. Offer comparison and the follow-up email drafts use the engine plus the AI. The buyer sends mail from their own account; replies are pasted back and applied only after confirmation.

**Lender email assistant (demo, built on the `email-send-demo` branch)**

The assistant can draft an email to a lender (`propose_email`), but it cannot send one. The flow is: the user chats and gets an estimate, the assistant creates a draft in the outbox, the user reads and edits it, presses Send, waits out a short undo hold, and the server sends it in the background. A simulated lender then replies, and the app reads the reply and offers its terms to the user.

- **Nothing is delivered.** The only transport is `DemoTransport`, which records the email. `BHS_MAIL_MODE` accepts only `demo`; `config.py` refuses to start with anything else, and `policy_for()` / `transport_for()` raise for real modes.
- **Allow-all recipients is demo only.** Any single well-formed address is accepted because nothing leaves the machine. Real sending needs user accounts, a verified sending domain (Amazon SES) and a recipient allow-list first (ADR-8, Section 11).
- **Safeguards that stay on in the demo:** the confirmation is bound to a hash of the exact recipient, subject and body (any edit means confirming again); drafts with `[placeholders]` can't be confirmed; confirming twice never sends twice; a 10-second undo hold; 10 sends per hour per conversation; an audit trail per email; every figure in a draft must come from the buyer's own scenario or note; reply numbers must appear in the reply text; scam patterns are flagged.
- **Storage:** one JSON file per browser conversation under `data/mailbox/` (gitignored), keyed by a random id in `localStorage`. This is not an account. Anyone with the shared passphrase and the id can read that outbox, so real use needs sign-in first (Section 7.2).
- **Not built yet:** real delivery, receiving real replies (SES inbound), per-user accounts, retention jobs. The AI backend note in Section 8.1 applies: drafts and replies are sent to the AI provider.

### 3.4 External dependency register

| Dependency | Used for | Auth | Main risk | Mitigation today |
|---|---|---|---|---|
| Google Gemini API | Text, vision, embeddings, function calling | API key | Free-tier quota (third-party tests report about 500 requests a day on Flash-Lite; Google no longer publishes figures, [source](https://www.aifreeapi.com/en/posts/gemini-api-rate-limits-per-tier)). Free-tier data-use terms. Model alias drifts. | Retry with backoff on 429. Demo mode without AI. |
| Census Geocoder | Address to coordinates and tract | None | Availability | Retries, caching |
| FEMA NFHL and National Risk Index | Flood zone, hazards | None | Availability | Cache, stale fallback |
| FBI Crime Data Explorer | Crime rates | Optional key; falls back to the CDE site backend | The fallback is an unofficial backend and can change without notice | Optional official key, cache |
| NCES EDGE | Schools | None | Availability | Cache |
| OpenStreetMap Overpass | Amenities, noise sources | None | Fair-use limits, occasional timeouts | Cache, widened radius only when needed |
| Census Reporter (ACS) | Housing context | None | Third-party site, not an official API | Cache |
| CFPB HMDA data browser | Lender search | None | Two-filter limit per aggregation call; slow on cold counties; Connecticut county data missing | 30-day cache, statewide fallback |
| Census TIGERweb | County list (build time only) | None | None at runtime | Bundled `counties.json` |
| NMLS Consumer Access | License checks | n/a | No automated access allowed | Links out only |

### 3.5 Data stores

| Path or location | Contents | Size today | Persistence |
|---|---|---|---|
| `data/packages` | Building PDFs and photos (synthetic) | 1.3 MB | Instance disk; also tracked in git |
| `data/results` | Analysis JSON and Q&A indexes (vectors) | 0.6 MB | Instance disk; tracked in git |
| `data/property_results` | Property reports | 0.3 MB | Instance disk; tracked in git |
| `data/property_cache` | Cached public API responses (including HMDA) | 1.9 MB | Instance disk; partly tracked in git |
| `data/model` | LightGBM model and model card | 0.4 MB | Instance disk; tracked in git |
| Browser `localStorage` | Calculator inputs, offers, conversation log, buyer name | Per user | Browser only |

### 3.6 Deployment and environments

- One environment (`dev`), deployed on every push to the `dev` branch. There is no staging or production.
- Required repository secrets: `AWS_ROLE_ARN`, `SG_ID`, `HOST`, `DEPLOY_SSH_KEY`.
- The workflow builds the frontend with `npm install` because the committed `package-lock.json` is out of sync with `package.json`. It does not run the test suite.
- The infrastructure itself (instance, security group, role, Elastic IP, DNS, TLS) is not defined in the repository. **[confirm]** how TLS terminates for the dev domain, whether the EBS volume is encrypted, and whether a GPU instance type is still in use.
- Two design documents describe a fuller AWS setup that is **not implemented in code**: `DEPLOY_AWS_GOOGLE_SSO.md` (ALB with Google sign-in, private subnets, SSM Session Manager) and `EC2_OLLAMA_SETUP.md` (Ollama on a GPU instance).

---

## 4. Tech stack

| Layer | Today | Target | Reason for the change |
|---|---|---|---|
| Frontend | React 19, Vite, TypeScript, Tailwind v4, Radix, TanStack Query | Same, plus route-level code splitting | The stack is current and productive. Only payload size needs work. |
| Hosting of the UI | Served by FastAPI | Same container at first. S3 plus CloudFront later (Phase 3). | One origin keeps cookies and SSE simple. |
| API | FastAPI, Python 3.12, uvicorn, one process | Same framework in a container, 2 or more tasks, multiple workers | Horizontal scale and zero-downtime deploys. |
| Compute | One EC2 instance | ECS on Fargate (ARM64 if wheels allow, **[confirm]** PyMuPDF and LightGBM) | No servers to patch, health-based replacement, scale on demand. |
| Background work | In-request with a global lock | SQS plus a Fargate worker service (Phase 2) | Long AI jobs should not hold web requests. |
| Application data | JSON files on disk | RDS PostgreSQL (JSONB for reports, `pgvector` for document embeddings) | Multi-user queries, transactions, backups, point-in-time recovery. |
| Documents and photos | Disk | S3 (SSE-KMS, versioning, lifecycle rules) | Durable, cheap, per-tenant prefixes. |
| Cache of public API data | Disk JSON, 30-day TTL | Postgres table with expiry (simple) or DynamoDB with TTL | Shared across tasks. ElastiCache is not needed at this scale. |
| Identity | Shared passphrase | Amazon Cognito user pool (email, Google, Microsoft via OIDC) | Real users, MFA, outside buyers. |
| AI | Gemini API (free tier) or local Ollama | Gemini paid tier or Amazon Bedrock behind the existing `llm.py` interface | Data-use terms, IAM-based access, no API key to manage. |
| ML model | LightGBM file in the repo | Versioned artifact in S3, loaded at start | Reproducible releases and rollback. |
| Secrets | Env vars, `.env`, GitHub secrets | AWS Secrets Manager or SSM Parameter Store, injected by the task role | Rotation and audit. |
| Edge | None | ALB with ACM certificate, AWS WAF (managed and rate-based rules) | TLS, abuse protection. |
| IaC | None | Terraform or AWS CDK (team's choice) | Repeatable, reviewable infrastructure. |
| CI/CD | GitHub Actions, rsync over SSH | GitHub Actions with OIDC, build image, scan, push to ECR, deploy to ECS with circuit-breaker rollback | Safe, versioned releases. |
| Observability | journald | CloudWatch Logs (JSON), metrics, alarms, dashboards, X-Ray or OpenTelemetry | Detect and diagnose problems. |
| Testing | pytest (70 tests) | Add lint, type check, dependency audit, a small LLM evaluation set, load tests | Gates before deploy. |

---

## 5. Architecture decisions

| ID | Decision | Status | Alternatives considered | Revisit when |
|---|---|---|---|---|
| ADR-1 | Keep FastAPI and React as the application stack | Accepted | Rewrite in Node or Next.js | Never needed for scale; revisit only for team skills. |
| ADR-2 | Deterministic code does all lending math; the AI only drafts, explains and extracts, and its output is verified in code | Accepted | Let the model compute | Never. This is the core trust property. |
| ADR-3 | Offers, calculator inputs and email threads stay in the browser | Accepted for now | Server-side accounts and storage | Users ask for cross-device sync. Moving it server-side increases liability and compliance scope. |
| ADR-4 | Gemini API replaces local GPU models | Accepted | Ollama on GPU, Bedrock | Real borrower data arrives (needs paid terms or Bedrock). |
| ADR-5 | Containers on ECS Fargate behind an ALB | Proposed | Keep EC2, App Runner, Lambda | App Runner has shorter request limits than our SSE streams; Lambda does not suit 100 s streaming. Revisit if traffic stays tiny. |
| ADR-6 | RDS PostgreSQL plus S3 for data | Proposed | DynamoDB, Aurora Serverless v2 | DynamoDB if access stays key-only and tenants stay few. Aurora Serverless v2 if load becomes very spiky. |
| ADR-7 | Cognito for identity, ALB-based authentication first | Proposed | ALB with Google OIDC (the repo's design doc), Auth0 | Needed outside Google (Microsoft users), so Cognito with federation fits. |
| ADR-8 | Email follow-up stays "draft and open in your own mail app" until accounts exist | Accepted | Gmail API and Microsoft Graph OAuth, Amazon SES | Phase 3. Gmail read scopes need Google verification and possibly a security assessment. |
| ADR-9 | No automated NMLS lookups; link out | Accepted | Scraping (not allowed), B2B Access subscription | The business wants in-app license verification. |
| ADR-10 | Separate AWS accounts for dev, stage and prod under AWS Organizations | Proposed | One account with tags | Before real user data exists. |
| ADR-11 | Terraform or CDK for all infrastructure | Proposed | Console, CloudFormation by hand | Team preference decides the tool. |

---

## 6. Target architecture

### 6.1 Diagram

Dashed items are Phase 2 or later.

```mermaid
flowchart TB
  users(["Buyers, agents, lenders"]) --> r53["Route 53"]
  r53 --> waf["AWS WAF<br/>managed + rate-based rules"]
  waf --> alb["Application Load Balancer<br/>ACM TLS, Cognito sign-in"]
  subgraph vpc["VPC across 2 Availability Zones"]
    subgraph pub["Public subnets"]
      alb
      nat["NAT gateway"]
    end
    subgraph priv["Private subnets"]
      api["ECS Fargate: web and API service<br/>FastAPI + React build, 2 or more tasks"]
      worker["ECS Fargate: worker service<br/>analysis jobs"]
      rds[("RDS PostgreSQL, Multi-AZ<br/>JSONB + pgvector")]
    end
  end
  alb --> api
  api --> rds
  api --> s3[("S3: documents, photos, model files<br/>SSE-KMS, versioned")]
  api -.-> sqs[["SQS job queue"]]
  sqs -.-> worker
  worker -.-> rds
  worker -.-> s3
  api --> nat
  nat --> ext["Public data APIs<br/>Census, FEMA, FBI, NCES, OSM, HMDA"]
  api --> llm["LLM: Gemini API or Amazon Bedrock"]
  sm["Secrets Manager / SSM"] -.-> api
  cw["CloudWatch logs, metrics, alarms<br/>X-Ray or OpenTelemetry"] -.-> api
```

### 6.2 Network

- One VPC, two AZs. The ALB and NAT gateway sit in public subnets. Tasks and the database sit in private subnets.
- Security groups: the ALB accepts 443 from the internet. The tasks accept traffic only from the ALB. The database accepts traffic only from the tasks.
- Gateway endpoint for S3 (free). Interface endpoints for ECR, CloudWatch Logs and Secrets Manager cut NAT traffic and cost once volume justifies their hourly price.
- Outbound calls to public data APIs and the AI provider go through the NAT gateway. In dev, tasks may run in public subnets with locked-down security groups to avoid the NAT cost.
- The ALB idle timeout must be raised (the repo's deploy guide suggests 900 s) so SSE streams are not cut mid-analysis.

### 6.3 Data model (proposed)

| Table or prefix | Key fields | Notes |
|---|---|---|
| `tenants`, `users` | Cognito `sub`, tenant id, role | Roles: buyer, agent, lender analyst, admin. |
| `buildings`, `analyses` | tenant id, building id, JSONB result, model version, created at | Replaces `data/packages` and `data/results`. Documents stay in S3 under `tenant/{id}/`. |
| `doc_chunks` | analysis id, document, page, text, `vector` | Replaces JSON vectors. `pgvector` similarity search. |
| `property_reports` | user id, address id, JSONB result, source timestamps | Replaces the shared "recent" list with per-user history. |
| `source_cache` | source, key hash, JSONB value, expires at | Shared public-API cache with TTL. |
| `audit_log` | user id, action, resource, time, request id | Who opened which building or report. |

Offers, calculator inputs and the email conversation log stay in the browser (ADR-3).

### 6.4 Asynchronous processing (Phase 2)

- The API creates a job (condo analysis or property report), returns a job id, and a worker picks it up from SQS.
- Progress is written to the database and streamed to the browser over SSE or polling. This removes the global lock and lets several analyses run at once.
- Jobs are idempotent by job id. A dead-letter queue catches repeated failures. A visibility timeout is set above the longest expected job.
- Until traffic needs this, keep the in-process flow but add a per-user concurrency limit.

### 6.5 AI architecture

- Keep `app/llm.py` as the single interface and add a `bedrock` backend next to `ollama` and `gemini`. Verify model availability, tool-use support and embeddings in the chosen region at design time.
- Pin exact model versions in configuration. The current default `gemini-flash-lite-latest` is a moving alias and can change behavior without a code change.
- Store prompts and system messages in versioned files and record the prompt version and model version with every result.
- Cache AI outputs by a hash of the inputs (for example Loan Estimate extraction and property briefs) to cut cost and latency.
- Keep the verification layer (citation checks, number checks, figure allow-lists) in front of every AI result. Add provider guardrails (for example Bedrock Guardrails) as a second layer if Bedrock is adopted.
- Choose the smallest model that passes the evaluation set (Section 8.2).

### 6.6 Identity and access

- Cognito user pool with email sign-up, Google and Microsoft federation, and optional MFA.
- ALB `authenticate-cognito` in front of the app first (the repository's SSO design already adds a signed-header check in `main.py`; adapt its claims). Move to token-based API authorization if non-browser clients appear.
- Authorization lives in the API: every query is scoped by tenant and user. Public demo buildings are flagged explicitly and visible to everyone.
- IAM: one task role per service with least privilege (specific S3 prefixes, specific secrets). No wildcard policies.

### 6.7 Environments and accounts

- Three AWS accounts under AWS Organizations: dev, stage, prod, plus a shared tooling or logging account if the team grows. IAM Identity Center for human access.
- The same container image and the same IaC modules in every environment, differing only by configuration.
- Dev is scheduled to scale down overnight.

### 6.8 CI/CD

```mermaid
flowchart LR
  pr["Pull request"] --> ci["CI: pytest, lint, type check,<br/>pip-audit, npm audit, LLM eval set"]
  ci --> build["Build container image<br/>scan, push to ECR"]
  build --> dev["Deploy to dev via OIDC role"]
  dev --> stage["Promote to stage"]
  stage --> approve{"Approval"}
  approve --> prod["Deploy to prod<br/>ECS rolling update with circuit breaker"]
  prod --> alarms["CloudWatch alarms<br/>auto rollback on failure"]
```

- Immutable images tagged with the commit. Keep the last several for rollback.
- Fix `package-lock.json` and use `npm ci`. Pin GitHub Actions to commit SHAs. Enable Dependabot.
- Replace the SSH-based deploy with an ECS deployment. The temporary-SSH design in the current workflow is sound for EC2 but is not needed once tasks run on Fargate.

### 6.9 Observability

- Structured JSON logs with a request id, route, status, duration, tenant and user id (never the request body or document text).
- Metrics: request count, latency and errors per route; per-source success rate and latency; AI calls, tokens, latency, errors and verification failures per feature; queue depth and job duration.
- Alarms: 5xx rate, p95 latency, unhealthy tasks, AI error rate, external source failure rate, budget thresholds.
- `/healthz` for liveness (process only) and `/readyz` for readiness (database reachable). Keep `/api/status` for the UI, but do not use it as a load balancer probe because it calls the AI provider.
- A CloudWatch Synthetics canary that loads the home page and runs one calculator request.

---

## 7. Well-Architected pillar review

Each table lists what the code shows today, the risk, and the action with its phase (P0 to P3).

### 7.1 Operational Excellence

Focus: organization, preparing the workload, operating it, and evolving it.

| Area | As built | Risk | Action |
|---|---|---|---|
| Infrastructure as code | Instance, security group, role, DNS and TLS are created by hand. Only the deploy workflow is in the repo. | High | Terraform or CDK for network, compute, data, IAM and DNS, reviewed through pull requests (P1). |
| CI quality gates | The workflow builds and deploys. It runs no tests, lint or dependency audit. `npm install` is used because the lockfile is out of sync. | High | A required job for pytest, lint, type check and audits before any deploy. Repair the lockfile and use `npm ci` (P0). |
| Deployment safety | rsync with `--delete` into the live directory, restart, 60 s health poll. No versioned releases and no rollback. | Medium | Immutable images, ECS rolling update with circuit breaker and automatic rollback (P1). |
| Environments | One `dev` environment on the deploy branch. | Medium | Dev, stage and prod in separate accounts (P1 to P2). |
| Observability | stdout to journald. No metrics, alarms, tracing or dashboards. `/api/status` is the only probe. | High | `/healthz` and `/readyz`, JSON logs to CloudWatch, metrics, alarms and tracing (P0 for health and logs, P1 for the rest). |
| Runbooks | Setup guides exist. No incident runbooks. | Low | Runbooks for failed deploy, AI outage, data-source outage, key rotation and restore (P1). |
| Configuration | Environment variables set through systemd or `.env`. Code defaults are unsafe (`BHS_PASSPHRASE=compass`, `BHS_HOST=0.0.0.0`). | Medium | Validate configuration at startup and refuse to start with unsafe values (P0). |
| Code and data separation | 207 data files are tracked in git, including caches. | Low | Keep small seed data in git; move caches and runtime data out; use S3 for artifacts (P1). |
| Learning | 70 tests cover the engine, API, parsers and email safeguards. | Strength | Add post-incident reviews and track deployment frequency and failure rate (P2). |

### 7.2 Security

Focus: identity, detection, infrastructure protection, data protection, incident response, application security.

| Area | As built | Risk | Action |
|---|---|---|---|
| Authentication | One shared passphrase. The cookie token is an HMAC of a random per-process secret, so every restart logs everyone out. The code default is `compass`. | High | Cognito (P1). Interim: require an explicit strong passphrase and fail closed if unset (P0). |
| Authorization and tenant isolation | None. Any signed-in user can list and open every building and sees every recent property search. | High | Tenant and user scoping on every query; per-tenant S3 prefixes; audit log (P1). |
| Session cookie | `HttpOnly` and `SameSite=Strict`; no `Secure` flag; no CSRF token (partly mitigated by SameSite and JSON bodies). | Medium | Set `Secure` (and the `__Host-` prefix) behind HTTPS (P0); move to Cognito tokens (P1). |
| Edge protection | No WAF. The only throttle is a 0.3 s delay on login. AI endpoints can be called repeatedly, which costs money. | High | WAF managed rules and rate-based rules (P1). Per-session limits on AI endpoints in the app (P0). |
| Transport and headers | `X-Content-Type-Options`, `X-Frame-Options: DENY` and `Referrer-Policy` are set. No HSTS or CSP. TLS termination point not visible in the repo **[confirm]**. | Medium | HSTS at the ALB. A CSP that allows self and the map tile host (P1). |
| Secrets | Plain environment variables on the instance; the Gemini key sits in `.env` locally. | Medium | Secrets Manager or SSM, injected by task role, with rotation. Restrict the Gemini key by API and quota (P0 to P1). |
| Data protection | No application-level encryption. Disk encryption **[confirm]**. Browser storage holds income, debts, offers and email threads. | Medium | Encrypt EBS, S3 and RDS with KMS. Retention and delete controls (Section 9.2). State the browser-storage risk in the privacy notice. |
| Third-party AI data flow | Prompts, condo document text, photos, PDFs and lender replies go to Gemini. Free-tier terms can allow provider use of the data **[confirm current terms]**. The interface and README still say the data stays local (Section 8.1). | High for real data | A paid tier with data-use terms, or Bedrock. A data-processing agreement. Redact before sending where practical (P1). |
| CI/CD security | Strong: OIDC role, SSH open only to the runner IP during a deploy, pinned host key. Weaker: a long-lived SSH private key secret; actions pinned by tag. | Low to Medium | ECS deploy removes SSH. Pin actions by SHA. Dependabot (P1). |
| Application security | Pydantic validation with bounds and `extra=forbid` on mortgage routes. Uploads checked by PDF magic bytes, 25 MB cap and sanitized names. IDs allow-listed by regex. PDF parsing runs in the API process. Photo and page endpoints use sanitized names. | Medium | Dedicated review of file-serving routes. Parse PDFs in an isolated worker with no network. Antivirus scan on upload. Add SAST and `pip-audit`/`npm audit` (P1 to P2). |
| Detection and response | No CloudTrail, GuardDuty, Config or Security Hub defined **[confirm]**. No application audit log. | Medium | Organization trail, GuardDuty, Security Hub, app audit log, incident response plan (P1). |
| AI-specific controls | Strong for reply analysis: untrusted-data framing, every number must appear in the email, nothing applied without confirmation, scam-pattern flags. Document extraction relies on citation verification. | Low to Medium | Extend the same pattern to all new AI features. Add provider guardrails if on Bedrock (P2). |

### 7.3 Reliability

Focus: foundations, workload architecture, change management, failure management.

| Area | As built | Risk | Action |
|---|---|---|---|
| Single points of failure | One instance, one AZ, one uvicorn process, one Elastic IP. | High | Two or more Fargate tasks across two AZs behind an ALB; Multi-AZ database (P1). |
| State durability | Results, uploads and caches exist only on the instance disk. No backup is defined in the repo **[confirm EBS snapshots]**. | High | EBS snapshot schedule now (P0). Then S3 plus RDS with point-in-time recovery and AWS Backup (P1). |
| Stateless service | The auth secret, the AI-availability cache and the analysis lock are all in process memory. Multiple workers or tasks would break sign-in. | Medium | Remove per-process state (Cognito removes the auth secret; the lock moves to the queue) (P1 to P2). |
| Long work in requests | Analyses stream over SSE inside the request. A global lock allows one analysis at a time; others receive a "busy" response. | Medium | Queue and workers; jobs are idempotent; progress stored in the database (P2). |
| Dependency failure | Strong: status envelopes, stale-cache fallback, per-call retries, demo mode when AI is off. Gaps: fixed 45 s timeouts, no circuit breaker, no overall deadline, fixed retry delay. | Low | Per-source deadlines (10 to 15 s), an overall deadline with partial results, exponential backoff with jitter, circuit breaker (P1). |
| Quotas and limits | Gemini free-tier daily quota is low. OSM Overpass and the unofficial FBI endpoint are fair-use only. | High as usage grows | Paid AI tier, request queue, caching, an official FBI key, and a fallback plan per source (P1). |
| Change management | In-place deploys with no canary. Tests exist but are not run in CI. | Medium | Tests gate every deploy; rolling or blue/green with alarms (P1). |
| Backup and recovery | RTO and RPO undefined. No restore has been tested. | High | Set targets (Section 2.5). RDS PITR, S3 versioning, IaC rebuild, a restore test each quarter (P1). A second region only if the business requires it (P3). |
| Health checks | None except `/api/status`, which depends on the AI provider. | Medium | `/healthz` and `/readyz` (P0). |

### 7.4 Performance Efficiency

Focus: selecting resources, reviewing choices, monitoring, and making trade-offs.

| Area | As built | Risk | Action |
|---|---|---|---|
| Compute selection | CPU only now that the AI is hosted. A GPU is no longer needed. | Low | Right-size from a load test. Try ARM64 (Graviton) after confirming wheels for PyMuPDF and LightGBM (P2). |
| Property report latency | About 100 s with Gemini; about 430 s with a local 7B model. Seven public-data calls run in sequence, each allowed 45 s plus retries. | Medium | Run source calls in parallel with a per-source deadline, return partial results, pre-warm popular addresses. Target at most 30 s (P1). |
| Condo analysis | Documents and photos processed one at a time. About 13 s for one six-document package. | Low | Process documents in parallel; batch embeddings (P2). |
| Lender search | 7 to 13 s on a cold county (about two HMDA calls per lender across up to 30 lenders); 0.2 s cached. | Low | Pre-compute popular counties, refresh in the background (P2). |
| Frontend payload | One JS chunk of about 1.5 MB (about 470 KB gzip); the build warns about it. | Medium | Route-level code splitting; lazy-load the map and charts (P1). |
| Caching | Public-API cache on local disk with a 30-day TTL. Static files are served with `no-cache`, so hashed assets are revalidated every load. | Medium | Long-lived `immutable` caching for hashed assets; a shared database cache; CloudFront in Phase 3 (P1 to P3). |
| Data access | One file per record. The document Q&A index is JSON vectors scored in memory. | Low now | Postgres with `pgvector` when the corpus or user count grows (P2). |
| Performance monitoring | None. | Medium | p50 and p95 per route and per external source, tied to the targets in Section 2.5 (P1). |

### 7.5 Cost Optimization

Focus: financial management, awareness, cost-effective resources, demand management, optimizing over time.

**What is already saved.** The team's deploy guide prices a GPU instance at roughly $1.0 to $1.9 per hour (g5 and g6e families), which is about $730 to $1,400 per month if left running. Using the Gemini API removes that.

| Area | As built | Risk | Action |
|---|---|---|---|
| Cost visibility | No budgets, anomaly detection or tagging defined **[confirm]**. | Medium | AWS Budgets with alerts, Cost Anomaly Detection, and tags (`app`, `env`, `owner`) on every resource (P0). |
| AI spend | Free tier today. Paid usage will scale with users and with chat length. Each assistant message uses 2 to 3 model calls. | Medium | Per-user daily quotas, caching by input hash, the smallest adequate model, token and cost metrics per feature (P1). |
| Network | A NAT gateway has a fixed monthly cost (the repo guide cites about $33 per NAT per month) plus data charges. | Medium | One NAT in non-prod, public subnets for dev tasks, S3 gateway endpoint, interface endpoints only when traffic justifies them (P1). |
| Idle capacity | The instance runs all day. | Low | Fargate with scheduled scale-down for non-prod (P1). |
| Commitments | None. | Low | Consider a Compute Savings Plan only after about three months of stable usage (P3). |
| Storage and logs | Unbounded disk. No log retention policy. | Low | S3 lifecycle rules, 30 to 90 day log retention, delete old caches (P1). |
| Third-party data | All public data APIs are free. | Low | Watch the optional official FBI key and any future paid data sources. |

**Indicative monthly cost (order of magnitude; us-east-1; excludes AI usage and taxes).** The ALB and NAT figures come from the repo's deploy guide; the rest are estimates.

| Item | Dev | Production (Phase 1) |
|---|---|---|
| Fargate tasks | 1 small task, about $10 | 2 tasks of 0.5 vCPU and 1 GB, about $35 |
| Application Load Balancer | about $20 | about $20 to $25 |
| NAT gateway | none (public subnets) | about $33 plus data |
| RDS PostgreSQL | single-AZ micro, about $13 | Multi-AZ small, about $50 to $60 |
| S3, CloudWatch, Secrets Manager, KMS | about $5 to $10 | about $20 to $30 |
| WAF | none | about $10 to $20 |
| **Total** | **about $50 to $90** | **about $180 to $260** |

### 7.6 Sustainability

Focus: reducing the energy and resources needed to run the workload.

| Area | As built | Action |
|---|---|---|
| Utilization | One always-on instance, sized for a GPU workload originally. | Right-size from measurements; scale tasks down when idle; consider Graviton (P1 to P2). |
| Avoid idle accelerators | Already removed by using a shared hosted AI service rather than a dedicated GPU. | Keep it that way (ADR-4). |
| Region | `us-east-1`. | If latency allows, pick a region with lower carbon intensity, and use the AWS Customer Carbon Footprint Tool to track it **[confirm availability]**. |
| Software patterns | Public data is cached (good). AI outputs are not cached. Prompts can be long (Loan Estimate text is capped at 20,000 characters). | Cache AI outputs by input hash, trim prompts, prefer smaller models (P1). |
| Data lifecycle | Everything is kept forever. | Retention schedule and deletion (Section 9.2). |
| Frontend | A 1.5 MB script sent on every load with no long-term caching. | Code splitting and immutable caching reduce transfer (P1). |
| Build and deploy | Frontend rebuilt on every deploy; no layer caching. | Docker layer and dependency caching in CI (P1). |

---

## 8. AI lenses review

### 8.1 Responsible AI Lens

The lens uses eight dimensions. This is how the application stands against each.

| Dimension | As built | Gap and action |
|---|---|---|
| Fairness | Property Intelligence excludes demographic data by design, scores each section separately, and filters "good or bad neighborhood" language from AI briefs. Email drafts must not mention protected characteristics. | No test set to check outputs for bias. Add fairness test prompts and review samples (P2). If outputs ever feed lending or insurance decisions, run formal bias testing. |
| Explainability | Condo facts carry quoted citations with page highlighting. Scores show their reasons. The model card explains the special-assessment model. | Add per-feature explanations for the property fit score weights (largely present) and keep the model card current with each release. |
| Privacy and security | Calculator and offers stay in the browser. Reply and PDF analysis is not stored. Lender contacts are withheld from the assistant. | Server-side policies for logs and prompts; paid AI terms; retention schedule (P1). |
| Safety | Scam and wire-fraud flags on lender replies. No automatic sending of email. Stated limits on what an emailed quote means. | Add clear disclaimers on every AI answer; review the scam patterns every few months (P2). |
| Controllability | A person reviews every draft, picks the send method, and confirms every change from a reply. | Keep this pattern for any new action. Add an easy way to report a wrong answer (P2). |
| Veracity and robustness | Strong. Numbers must appear in the source text, citations must match page text, figures in drafts must come from the buyer's data. | No automated evaluation. Build a labeled set from the sample packages and Loan Estimates and run it in CI (P0 for a first small set, P2 for a full pipeline). |
| Governance | Tests and a model card exist. | Name an owner for AI behavior. Keep a record of prompt and model versions per result. Define a review step for prompt changes (P1). |
| Transparency | The financing screens name the AI provider and say when a draft is a template. The mortgage assistant says estimates are not offers. **But the rest of the interface is wrong under Gemini:** the footer ("AI runs on local models, condo documents never leave the network"), the header badge ("Local AI online"), the condo and property report subtitles ("Written by local AI", "runs locally"), the progress messages and the README ("Everything runs locally. No document data leaves the machine"). | **High.** Make every AI statement depend on the active backend, remove the "never leaves" claims whenever Gemini or Bedrock is used, and state the provider and its data-use terms in a privacy notice (P0 for the wording, P1 for the notice). Version-stamp results (P1). |

### 8.2 Generative AI Lens (including the agentic preamble)

| Topic | As built | Action |
|---|---|---|
| Model selection | `gemini-flash-lite-latest` (a moving alias) for text, vision and chat; `gemini-embedding-001` for vectors. | Pin versions. Compare two or three candidate models on the evaluation set and pick the cheapest that passes (P1). |
| Prompt management | Prompts are inline strings in code. | Move to versioned prompt files; log the version with each result (P1). |
| Output validation | Strict JSON mode and parsers with retries; verification of numbers, quotes and figures. | Keep. Add schema validation on every model JSON output (P1). |
| Retrieval | Page chunks embedded with Gemini embeddings, cosine similarity in memory. | `pgvector` and chunk metadata filters per tenant (P2). |
| Agentic behavior | The assistant calls read-only tools (calculator, lender search, offer comparison, letter check), capped at 6 steps. It has no tools that send, delete or change data. The email flow keeps a person in the loop. | Keep tools read-only. Validate every tool argument server-side (done through Pydantic models for most). Log each tool call with its arguments (P1). |
| Evaluation and testing | Unit tests with mocked model outputs; live checks done by hand. | An evaluation set with expected outputs run on every prompt or model change; track accuracy, verification-drop rate and cost per task (P0 to P2). |
| Cost and latency control | Retries with backoff on rate limits; no caching; no per-user budget. | Cache, quotas, and cost metrics per feature (P1). |
| Resilience | Local Ollama or demo mode when the provider is down. | Add a second hosted provider or Bedrock as a fallback. Test failover (P2). |
| Security | Untrusted lender text handled as data. Function-call arguments validated. | Add red-team prompts to the evaluation set (injection, data exfiltration, scam content) (P2). |

### 8.3 Machine Learning Lens (LightGBM special-assessment model)

| Topic | As built | Gap and action |
|---|---|---|
| Data | Trained on a synthetic portfolio, as the model card states. | Validate on real outcomes before any decision use. Document data lineage (P2). |
| Training pipeline | Scripts in `training/` and `data_gen/`. Artifacts committed to git. | Reproducible training job, versioned artifact in S3 with metrics, and a release step (P2). |
| Evaluation | A model card with metrics. | Add calibration and subgroup checks once real data exists. |
| Deployment | Loaded from disk at start. | Load a pinned version from S3; keep the previous version for rollback (P1). |
| Monitoring | None. | Track input distribution and prediction distribution against the training data; alert on drift (P2). |

---

## 9. Threat model and risk register

### 9.1 Main threats

| Asset | Threat | Today | Planned mitigation |
|---|---|---|---|
| Borrower financial data | Leak through logs, the AI provider, or browser compromise | Stored only in the browser; sent to Gemini when the assistant, drafts or PDF reading are used; logs contain request lines but not bodies | CSP, paid AI terms or Bedrock, log redaction, retention schedule, privacy notice |
| Uploaded association documents | Another user reads them; a malicious PDF attacks the parser | No isolation; PDF parsing in the API process | Tenant isolation, S3 prefixes, isolated parsing worker, antivirus scan |
| API keys (Gemini, FBI) | Leak or theft leads to cost abuse | Environment variables | Secrets Manager, key restrictions, budgets and quotas |
| Lender emails (untrusted) | Prompt injection, phishing, wire fraud | Strong in-code controls (Section 7.2) | Keep and extend; evaluation set with attack samples |
| Sessions | Cookie theft, brute force of the passphrase | HttpOnly and SameSite; weak default passphrase; no rate limit beyond a 0.3 s delay | Cognito, `Secure` cookies, WAF rate rules, MFA |
| Availability and cost | Abuse of AI endpoints | Single shared passphrase; no throttles | WAF, per-user quotas, alarms on AI spend |
| Supply chain | Malicious or vulnerable dependency or action | Lockfiles for Python; npm lockfile out of sync; actions pinned by tag | Dependency audits in CI, Dependabot, pin by SHA, image scanning |
| Repository | Runtime data and caches in git | 207 tracked data files | Separate seed data from runtime data |

### 9.2 Data retention (proposed)

| Data | Retention | Deletion |
|---|---|---|
| Public API cache | 30 days, then refresh | Automatic expiry |
| Property reports | 90 days, per user | User can delete; scheduled purge |
| Building packages and analyses | Until the tenant deletes them; default review after 12 months | Tenant admin deletes; S3 lifecycle |
| Logs | 30 to 90 days | CloudWatch retention |
| Audit log | 1 year | Archive to S3 |
| Browser storage | Until the user clears it | "Clear" button on the conversation log exists; add one for offers and calculator inputs |

### 9.3 Top risks

| # | Risk | Likelihood | Impact | Mitigation | Phase |
|---|---|---|---|---|---|
| R1 | A default or leaked passphrase exposes all data | High | High | Fail-closed config now; Cognito | P0, P1 |
| R2 | Instance loss destroys all state | Medium | High | Snapshots now; RDS and S3 | P0, P1 |
| R3 | Real borrower data sent to an AI tier whose terms allow provider use | Medium | High | Paid tier or Bedrock before real data | P1 |
| R4 | AI endpoint abuse causes a large bill or quota exhaustion | Medium | Medium | Per-user limits, WAF, budgets | P0, P1 |
| R5 | Model alias changes behavior silently | Medium | Medium | Pin versions, evaluation set | P0, P1 |
| R6 | A public data source changes or disappears (especially the unofficial FBI backend) | Medium | Medium | Official key, per-source health checks, graceful degradation (exists) | P1 |
| R7 | A bad deploy cannot be rolled back | Medium | Medium | Versioned images, circuit-breaker rollback | P1 |
| R8 | One user's searches or documents are visible to others | High today | High with real data | Tenant isolation, per-user history | P1 |
| R9 | A malicious PDF exploits the parser | Low | High | Isolated worker, upload limits, scanning | P2 |
| R10 | Outputs are used for lending decisions without governance | Low | High | Documented intended use, model governance, legal review | P2 |
| R11 | Users are told their documents stay local while Gemini receives them (misleading statement) | High today | High | Correct the interface and README wording now; privacy notice | P0 |

---

## 10. Roadmap

Effort: S is up to 2 days, M is up to a week, L is more than a week.

### Phase 0: quick wins on the current instance (1 to 2 weeks)

| Item | Effort |
|---|---|
| Correct the "AI runs locally / documents never leave the network" wording in the footer, header badge, report subtitles, progress messages and README so it reflects the active AI backend | S |
| Fail closed: require `BHS_PASSPHRASE` to be set; bind to localhost behind the proxy; add the `Secure` cookie flag | S |
| Add `/healthz` and `/readyz`; JSON logs; CloudWatch agent; first alarms (5xx, disk, process down) | M |
| CI job that runs pytest, lint, type check and dependency audits before deploy; fix the npm lockfile and use `npm ci` | S |
| EBS snapshot schedule for the data volume; test one restore | S |
| AWS Budgets, Cost Anomaly Detection and resource tags | S |
| Move `GEMINI_API_KEY` and `FBI_API_KEY` to SSM Parameter Store; restrict the Gemini key | S |
| Pin the Gemini model versions; first small evaluation set (10 to 20 cases) in CI | M |
| Per-session rate limits on AI endpoints and login attempts | S |
| Stop tracking runtime caches in git | S |

### Phase 1: production foundation (6 to 8 weeks)

| Item | Effort |
|---|---|
| Infrastructure as code for network, ECS, ALB, ACM, WAF, RDS, S3, IAM, KMS | L |
| Containerize the app; ECS Fargate service across two AZs | M |
| Cognito sign-in with Google and Microsoft; remove the shared passphrase | M |
| Tenant model and per-user scoping on every query; audit log | L |
| Move data to RDS PostgreSQL and S3; migration script from `data/` | L |
| Secrets Manager; KMS keys; CloudTrail, GuardDuty and Security Hub | M |
| CI/CD to ECR and ECS with circuit-breaker rollback; separate dev, stage and prod accounts | L |
| Paid AI tier or a Bedrock backend in `llm.py`; per-user AI quotas; response cache | M |
| Parallelize the property report with per-source deadlines | M |
| Frontend code splitting and immutable asset caching | S |
| Dashboards, alarms, tracing; CloudWatch Synthetics canary | M |
| Privacy notice, retention jobs, delete controls | M |

### Phase 2: scale and AI maturity (4 to 6 weeks)

| Item | Effort |
|---|---|
| SQS job queue and worker service; remove the global lock | L |
| `pgvector` for document Q&A with tenant filters | M |
| Full evaluation pipeline and versioned prompt registry; red-team set | L |
| Isolated PDF parsing worker; upload scanning; SAST | M |
| Load tests, autoscaling policies, Graviton trial | M |
| Model artifact versioning in S3; drift monitoring for the LightGBM model | M |
| Second AI provider fallback and failover test | M |
| Restore and failover game day | S |

### Phase 3: as needed

- CloudFront with S3 for static assets (check SSE behavior through CloudFront first, or serve `/api` directly from the ALB).
- Multi-region recovery if the availability target requires it.
- Mailbox integration for the email agent: Gmail API and Microsoft Graph with OAuth (Google restricted-scope verification may apply) or Amazon SES with unique reply addresses.
- NMLS B2B Access for in-app license checks.
- Compute Savings Plan once usage is steady.

---

## 11. Decisions needed and next steps

| # | Question | Why it matters |
|---|---|---|
| 1 | Will production handle real lender documents and real borrower data, and from whom? | Sets compliance scope, the AI provider terms and the isolation model. |
| 2 | Single tenant per organization, or one shared pool with per-user history? | Drives the data model and authorization design. |
| 3 | Gemini paid tier, Amazon Bedrock, or both? | Data-use terms, cost, and whether a Bedrock backend is built in Phase 1. |
| 4 | Terraform or CDK? | Tooling and team skills. |
| 5 | Availability and recovery targets (Section 2.5) and a monthly budget cap | Decides Multi-AZ, DR scope and what can be scheduled off. |
| 6 | **[confirm]** How does the dev domain terminate TLS, is the volume encrypted, and is any GPU instance still running? | These change the Phase 0 list and the cost baseline. |
| 7 | Retention period for property searches and uploaded documents | Needed for the privacy notice and lifecycle rules. |
| 8 | Mailbox integration route and timing (OAuth versus SES) | Gmail read scopes may need Google's verification, which can take weeks. |
| 9 | Who owns AI behavior and signs off prompt or model changes? | Governance under the Responsible AI Lens. |

**Suggested next steps**

1. Hold a one-hour review of Sections 2.5 and 11 and settle the assumptions.
2. Record this assessment in the AWS Well-Architected Tool as a workload, add the Generative AI and Responsible AI lenses, and compare its answers with the tables above.
3. Start Phase 0. Most items are small and remove the three highest risks (R1, R2, R4).
4. Estimate Phase 1 in the AWS Pricing Calculator with real traffic assumptions.

---

## Appendix A: API inventory

| Route group | Routes | Calls AI | External calls |
|---|---|---|---|
| Auth and status | `POST /api/login`, `GET /api/status` | Status checks provider availability | Gemini model list (cached 60 s) |
| Condo buildings | `GET /api/buildings`, `GET /api/buildings/{id}`, `POST /api/buildings` (upload), `GET .../analyze` (SSE), `GET .../page`, `GET .../photo/{name}`, `POST .../ask`, `POST .../whatif` | Analyze, ask | Gemini |
| Property | `POST /api/property/lookup`, `GET /api/property/meta`, `GET /api/property`, `GET /api/property/{id}`, `GET .../analyze` (SSE) | Brief | Census, FEMA, FBI, NCES, OSM, ACS, Gemini |
| Model card | `GET /api/model-card` | No | No |
| Financing engine | `GET /api/mortgage/rules`, `POST .../preapproval`, `POST .../implied-dti` | No | No |
| Lender search | `GET .../counties`, `GET .../lenders` | No | HMDA |
| Offers | `POST .../offers/compare`, `POST .../offers/extract` | PDF reading | Gemini |
| Follow-up email | `POST .../followup/draft`, `POST .../followup/analyze`, `POST .../followup/analyze-pdf` | Yes | Gemini |
| Assistant | `POST .../chat` | Yes (tool calling) | Gemini, HMDA |

Everything under `/api/` except `/api/login` and `/api/status` sits behind the passphrase gate.

## Appendix B: Configuration

| Variable | Purpose | Default | Production note |
|---|---|---|---|
| `BHS_PASSPHRASE` | Shared passphrase; empty disables the gate | `compass` | Remove with Cognito. Until then, require an explicit value. |
| `BHS_HOST`, `BHS_PORT` | Bind address and port | `0.0.0.0`, `8000` | Bind to localhost or the container interface behind a load balancer. |
| `BHS_LLM_BACKEND` | `ollama` or `gemini` | `ollama` | Add `bedrock`. |
| `BHS_TEXT_MODEL`, `BHS_VISION_MODEL`, `BHS_EMBED_MODEL` | Model names | Per backend | Pin exact versions. |
| `BHS_LLM_TIMEOUT` | AI request timeout in seconds | 600 | Lower it and add a per-feature timeout. |
| `GEMINI_API_KEY`, `GEMINI_URL` | Gemini access | Empty, public endpoint | Secrets Manager. |
| `OLLAMA_URL` | Local model server | `http://127.0.0.1:11434` | Dev only. |
| `FBI_API_KEY` | Official FBI API key | `DEMO_KEY` | Obtain a real key. |
| `HMDA_YEAR` | Preferred HMDA data year | 2025 | Update yearly. |

## Appendix C: Glossary

| Term | Meaning |
|---|---|
| DTI | Debt-to-income ratio |
| HMDA | Home Mortgage Disclosure Act public lending data |
| NMLS | Nationwide Multistate Licensing System |
| Loan Estimate | The standard three-page lender cost form (TRID) |
| SSE | Server-Sent Events, used to stream progress |
| RTO and RPO | Recovery time and recovery point objectives |
| OIDC | OpenID Connect; used by GitHub Actions to assume an AWS role without stored keys |
| ADR | Architecture decision record |

## Appendix D: References

- [AWS Well-Architected Framework: definitions and pillars](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html)
- [The six pillars (AWS Partner Network blog)](https://aws.amazon.com/blogs/apn/the-6-pillars-of-the-aws-well-architected-framework/)
- [Generative AI Lens](https://docs.aws.amazon.com/wellarchitected/latest/generative-ai-lens/architecture.html)
- [Responsible AI Lens](https://docs.aws.amazon.com/wellarchitected/latest/responsible-ai-lens/responsible-ai-lens.html)
- [New and updated AI lenses at re:Invent 2025](https://aws.amazon.com/blogs/architecture/architecting-for-ai-excellence-aws-launches-three-well-architected-lenses-at-reinvent-2025/)
- [Google OAuth restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [NMLS B2B Access](https://mortgage.nationwidelicensingsystem.org/about/Pages/NMLSB2BAccess.aspx)
- In this repository: `DEPLOY_AWS_GOOGLE_SSO.md`, `EC2_OLLAMA_SETUP.md`, `.github/workflows/deploy-dev.yml` (on the `dev` branch)
