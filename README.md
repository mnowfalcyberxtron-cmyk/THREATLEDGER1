# ThreatLedger v2.0 — Enterprise Cyber Threat Intelligence (CTI) Monitoring Platform

[![Version](https://img.shields.io/badge/Version-2.0-10B981)](https://threatledger.vercel.app)
[![Next.js 16](https://img.shields.io/badge/Next.js-16.4.6-black?logo=next.js)](https://nextjs.org/)
[![Turbopack](https://img.shields.io/badge/Turbopack-Ready-blueviolet)](https://turbo.build/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)](https://www.typescriptlang.org/)
[![Tailwind CSS 4](https://img.shields.io/badge/TailwindCSS-v4-06B6D4?logo=tailwindcss)](https://tailwindcss.com/)
[![Prisma 7](https://img.shields.io/badge/Prisma-7.10-2D3748?logo=prisma)](https://www.prisma.io/)
[![Cloudflare R2](https://img.shields.io/badge/Cloudflare_R2-Private_Storage-F38020?logo=cloudflare)](https://developers.cloudflare.com/r2/)

ThreatLedger is an enterprise Cyber Threat Intelligence (CTI) monitoring, analyst operations, and AI-assisted SOC command platform. Designed for commercial SOCs, incident response teams, and threat research units, ThreatLedger automates continuous surveillance of ransomware syndicates, coordinates analyst investigations with working-day deadlines and standardized checklists, manages multi-version deliverables in private Cloudflare R2 storage, and provides role-scoped AI intelligence briefings.

---

## 🆕 What's New in v2.0

- **ThreatLedger AI Copilot (`/ai-assistant`)**: Interactive CTI & SOC operations assistant with role-scoped live database & log visibility (`ADMIN`/`SUPER_ADMIN` see full team metrics and audit/sync logs; `ANALYST` sees own tasks + full threat intelligence), plus full support for general cybersecurity, CVE, MITRE ATT&CK, DFIR, and detection-engineering queries.
- **One-Click Executive SOC Brief (`/dashboard`)**: Generates real-time operational and threat landscape summaries directly from the command center.
- **AI Research Brief Helper (`/my-tasks/[id]`)**: Synthesizes group profile, victimology, exploited CVEs, malware/tooling, MITRE ATT&CK techniques, and investigation pivots inside the analyst workbench.
- **Multi-Key & Multi-Model AI Failover**: Automatic failover across primary and fallback API keys and candidate models with compact token-budget management.
- **Analyst Self-Assignment**: Analysts can self-assign unallocated threat groups with automatic **2-working-day** deadline calculation and automated reviewer email notification.
- **Working-Day Deadline Engine**: Strict Monday–Friday deadline enforcement (`11:59 PM IST`), working-day reminders (`2 days before`, `1 day before`, `due date at 9:00 AM IST`), and deadline versioning.
- **Full Claimed Victim Hydration**: Automatic synchronization and pagination of full claimed victim inventories per group, with accurate `Claimed Victims / Indexed actor claims` labeling.
- **Team Invite Management**: Revoke pending invitations and issue fresh invite links cleanly from Team Management.

---

## 🛡️ Core Architectural Pillars & Compliance Standards

### 1. Section 31 Compliance — Physical MIME Document Delivery
- **Strict Prohibition on Link Substitution:** When an analyst submits an intelligence report for formal evaluation, ThreatLedger's serverless dispatch engine fetches the exact binary bytes from private Cloudflare R2 storage and packages the physical document as a MIME attachment.
- Public URLs, expiring links, or external hosting proxies are forbidden for report delivery dispatches.

### 2. Section 35 Decoupling — Submission ≠ Approval
- **Cryptographic Separation of Roles:** An analyst submitting an intelligence deliverable is structurally prevented from approving their own research.
- Dedicated reviewer queues track independent evaluation verdicts (`APPROVED`, `CHANGES_REQUESTED`, `REJECTED`) with separate timestamps (`submittedAt` vs `approvedAt`), designated reviewers (`reviewedById`), and version progression history.

### 3. Section 26 — Standardized 15-Point Research Checklist
Every assigned syndicate investigation enforces a standardized quality control workflow:
1. Threat Syndicate Overview & Origins
2. Ransomware Family Lineage & Variants
3. MITRE ATT&CK TTP Mapping
4. Initial Access Vector Analysis
5. Lateral Movement & Privilege Escalation Techniques
6. Defense Evasion & Anti-Forensics
7. Exfiltration Protocols & Data Leak Site (DLS) Infrastructure
8. Cryptographic Ransom Mechanism & Note Artifacts
9. Associated Common Vulnerabilities & Exposures (CVEs)
10. Target Sector & Geographic Distribution
11. Known Victim Enumeration & Claim Verification
12. Dark Web Forums & Negotiation Channels
13. Indicators of Compromise (IOCs) Curation
14. Defensive Detection Rules (YARA / Sigma)
15. Remediation & Hardening Guidance
*Items marked as `NOT_APPLICABLE` require mandatory documented operational justification.*

### 4. Regional Standard — Asia/Kolkata (IST, UTC+5:30)
- All user-facing clocks, audit logs, and calendar boundaries are synchronized to `Asia/Kolkata`.
- "Newly Detected" syndicates are determined by calendar month boundaries evaluated in Indian Standard Time (1st of month at 00:00:00 IST to last day of month at 23:59:59 IST).

---

## ⚡ Feature Matrix

| Domain | Capabilities |
| :--- | :--- |
| **AI Copilot & Briefings** | `/ai-assistant` interactive copilot with Markdown rendering, `/dashboard` Executive SOC Brief, `/my-tasks/[id]` AI Research Brief, role-scoped live DB/log context (past, current & future months), and general CTI Q&A. |
| **Intelligence Feeds** | Continuous ingestion from `https://api-pro.ransomware.live` (`X-API-KEY`) and GitHub upstream monitoring (`JMousqueton/ransomware.live`). Baseline sync prevents false positives on first run. |
| **Multi-Source Discovery** | Multi-source threat actor correlation with **isMalicious API** (`DERIVED_OR_MIRRORED`), **RansomWatch Historical Archive** (`HISTORICAL_ARCHIVE`, read-only 2021–2026), and Ransomware.live PRO. Strict decoupling of `firstClaimAt` vs `firstObservedAt`. |
| **Syndicate Profiles** | Comprehensive dossiers featuring full claimed victim counts and rosters, active/inactive states, known aliases, MITRE TTPs, CVEs, tools, Source Intelligence observation provenance, and merge protocols. |
| **Analyst Operations** | Bulk, individual, and analyst self-assignment task allocation with batch IDs, strict Mon–Fri working-day deadlines, interactive 15-point quality checklist, and two-way notes (shared vs Admin-private). |
| **Private Object Storage** | Direct browser-to-R2 presigned upload architecture (bypassing Vercel request limits), short-lived download authorization (900s TTL), and progressive quota monitoring (70% notice, 85% warning, 95% hard-block). |
| **Supporting Evidence** | Dedicated private repository for victim datasets, screenshots, network graphs, and raw PCAP/IOC files with SHA-256 fingerprinting. |
| **Quality Governance** | Reviewer Sign-off Queue, version progression (`v1`, `v2`, etc.), revision feedback channels, team invite revocation, and immutable append-only audit trail. |
| **Analytics & Telemetry** | Monthly discovery trends, claimed victim industry sector breakdowns, country spread, analyst throughput metrics, and RFC 4180 CSV/JSON export engine. |

---

## 🚀 Quickstart & Local Setup

### 1. Prerequisites
- Node.js `v20+` or `v22+`
- PostgreSQL database (or Supabase project)
- Cloudflare R2 bucket (optional for local mock testing)

### 2. Installation
```bash
git clone <repository_url>
cd threatledger
npm install
```

### 3. Environment Configuration
Create a `.env` file in the project root:
```env
# Application
NODE_ENV=development
NEXT_PUBLIC_APP_URL=http://localhost:3000

# PostgreSQL / Supabase
DATABASE_URL="postgresql://postgres:[PASSWORD]@[HOST]:6543/postgres?pgbouncer=true"
DIRECT_URL="postgresql://postgres:[PASSWORD]@[HOST]:5432/postgres"

# Security & Authentication
APP_ENCRYPTION_KEY="64-hex-char-aes-256-gcm-key"
JWT_SECRET="generate-a-strong-random-64-char-string"

# Threat Intelligence APIs
RANSOMWARE_LIVE_API_KEY="your_ransomware_live_api_key"
RANSOMWARE_LIVE_BASE_URL="https://api-pro.ransomware.live"
ISMALICIOUS_API_KEY="your_ismalicious_api_key"
ISMALICIOUS_API_SECRET="your_ismalicious_api_secret"
ISMALICIOUS_BASE_URL="https://api.ismalicious.com"
GITHUB_TOKEN="your_github_personal_access_token"

# AI Copilot (Groq Primary + Fallbacks)
GROQ_API_KEY="your_groq_primary_api_key"
GROQ_API_KEY_FALLBACK="your_groq_fallback_api_key_1"
GROQ_API_KEY_FALLBACK_2="your_groq_fallback_api_key_2"

# Cloudflare R2 Storage (Direct-to-R2)
R2_ACCOUNT_ID="your_cloudflare_account_id"
R2_ACCESS_KEY_ID="your_r2_access_key_id"
R2_SECRET_ACCESS_KEY="your_r2_secret_access_key"
R2_BUCKET_NAME="threatledger-storage"
R2_ENDPOINT="https://<account_id>.r2.cloudflarestorage.com"

# Email Delivery (SMTP / Gmail / Resend)
GMAIL_SENDER_EMAIL="your_sender@gmail.com"
GMAIL_APP_PASSWORD="your_gmail_app_password"
SMTP_HOST="smtp.resend.com"
SMTP_PORT=587
SMTP_USER="resend"
SMTP_PASSWORD="re_your_resend_api_key"
SMTP_FROM="ThreatLedger CTI <notifications@yourdomain.com>"
RESEND_API_KEY="re_your_resend_api_key"
```

### 4. Database Setup & Prisma Client
```bash
npx prisma generate
npx prisma db push
```

### 5. Launch Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.
- If first run: navigate to `/setup` to bootstrap the initial Super Admin account.

### 6. Automated Test Suite
```bash
npm test
```
Executes **63 automated tests across 25 suites** covering all operational phases:
- Phase 1: Security, Bcrypt, Invites, RBAC, Asia/Kolkata formatting
- Phase 2: Monthly discovery boundaries, baseline engine, group merge
- Phase 3: 15-point checklist, Section 34/35 governance, private notes
- Phase 4: R2 object keys, extension validation, Section 35 decoupling
- Phase 5: Branded email templates, Section 31 MIME buffer attachment delivery, idempotency
- Phase 6: Monthly trends, RFC 4180 CSV export escaping, quota alerts
- Phase 7: Quota engine tiers (70/85/95%), capacity overflow protection, 900s TTL
- Phase 9: Working-day deadline management & official logo integration
- Multi-Source Discovery: isMalicious Base64 auth, AES-256-GCM vault, IST month boundaries, RansomWatch historical archive isolation, distinct date architecture

---

## 🔍 Multi-Source Threat Actor Discovery & Lineage Architecture

ThreatLedger implements an auditable multi-source discovery framework with strict date decoupling and source-lineage transparency:

### 1. Distinct Date Architecture (Eliminating Shared Timestamps)
- **First Public Claim (`firstClaimAt`):** The earliest documented public victim extortion claim made by the threat actor according to upstream feeds. Preserved independently; missing timestamps remain `NULL`.
- **First Observed by ThreatLedger (`firstObservedAt`):** The exact timestamp when ThreatLedger first ingested the actor. Recorded once and never overwritten during subsequent synchronizations.
- **Import Timestamp (`importedAt`):** Distinguishes archival data ingestion from live discoveries.

### 2. Source Lineage & Independence Rules
- **Ransomware.live API PRO:** Primary live feed (`INDEPENDENT`).
- **isMalicious Ransomware Intelligence:** Authenticated via server-generated `X-API-KEY: Base64(apiKey:apiSecret)` with AES-256-GCM database encryption. Explicitly classified as `DERIVED_OR_MIRRORED` (backed by Ransomware.live cache); never counted as an independent discovery alongside Ransomware.live.
- **RansomWatch Historical Archive (`joshhighet/ransomwatch`):** Archived 3 March 2026. Controlled, one-time idempotent import (`HISTORICAL_ARCHIVE`). Historical actors are strictly barred from inflating live monthly discovery metrics.

### 3. Regional Reporting Standard
All monthly discovery metrics and date filter boundaries are strictly calculated according to **Asia/Kolkata (IST, UTC+05:30)** calendar months (e.g. November 2026 runs from `2026-11-01 00:00:00 IST` to `2026-12-01 00:00:00 IST` exclusive in UTC).

---

## 📜 License
Internal CTI Operational Platform — Proprietary & Confidential.
All rights reserved.
