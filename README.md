# ThreatLedger — Enterprise Cyber Threat Intelligence (CTI) Monitoring Platform

[![Next.js 16](https://img.shields.io/badge/Next.js-16.4.6-black?logo=next.js)](https://nextjs.org/)
[![Turbopack](https://img.shields.io/badge/Turbopack-Ready-blueviolet)](https://turbo.build/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)](https://www.typescriptlang.org/)
[![Tailwind CSS 4](https://img.shields.io/badge/TailwindCSS-v4-06B6D4?logo=tailwindcss)](https://tailwindcss.com/)
[![Prisma 7](https://img.shields.io/badge/Prisma-7.10-2D3748?logo=prisma)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Prisma_PG-336791?logo=postgresql)](https://www.postgresql.org/)

ThreatLedger is a Cyber Threat Intelligence (CTI) monitoring, analyst operations, and AI-assisted SOC command platform. Built with Next.js App Router, Prisma + PostgreSQL, and TypeScript, it automates surveillance of ransomware groups, coordinates analyst investigations with working-day deadlines and standardized checklists, manages report deliverables and supporting evidence, and provides role-scoped AI briefings.

---

## 🛡️ Core Architecture & Governance

### 1. Physical MIME Report Delivery & Gmail Archive
- **Direct Attachment Dispatch:** When an analyst submits a research report, ThreatLedger fetches the binary file from storage (Cloudflare R2, Supabase staging, or secure local staging) and dispatches it as a physical MIME email attachment via Nodemailer/SMTP.
- **Configurable Sender & Templates:** Supports Gmail SMTP (`GMAIL_SENDER_EMAIL`, `GMAIL_APP_PASSWORD`) as well as custom SMTP/Resend transport, with encrypted credential storage (`APP_ENCRYPTION_KEY`) and editable email templates in Admin Settings.

### 2. Decoupled Submission & Independent Review
- **Separation of Roles:** Analysts submitting a deliverable cannot approve their own work.
- **Reviewer Queue (`/review-queue`):** Tracks independent verdicts (`APPROVED`, `CHANGES_REQUESTED`, `REJECTED`), `submittedAt` vs `approvedAt` timestamps, designated reviewers, and report version progression.

### 3. Standardized 15-Point Research Checklist
Every assigned group investigation enforces a 15-point CTI checklist (`NOT_APPLICABLE` items require documented justification):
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

### 4. Regional Standard — Asia/Kolkata (IST, UTC+5:30)
- User-facing timestamps, audit logs, working-day deadlines (`11:59 PM IST`), and monthly discovery boundaries are evaluated in `Asia/Kolkata`.

---

## ⚡ Implemented Modules & Routes

| Route | Role Scope | Capabilities |
| :--- | :--- | :--- |
| `/dashboard` | All | CTI command center with live group/victim/task metrics and one-click **AI Executive SOC Brief**. |
| `/ai-assistant` | All | **ThreatLedger AI Copilot** with formatted Markdown output, multi-key/model failover, role-scoped live DB & log context (past, current & future months), and general cybersecurity Q&A. |
| `/ioc-scanner` | All / Admin | **VirusTotal IOC Scanner** with in-memory multi-format extraction (PDF, DOCX, PPTX, XLSX, RTF, MBOX, ZIP, TAR/GZ/TGZ, text), MITRE ATT&CK TTP exclusion, row-level X-exclude/restore, durable scan jobs with 24h cache & 429 pause/resume, engine ratings, and CSV/XLSX/ZIP exports (Settings tab restricted to Admin/Super Admin). |
| `/discovery` | All | Multi-source threat actor correlation across Ransomware.live PRO, isMalicious, and RansomWatch historical archive with verification workflow. |
| `/monitoring` | All | Live ransomware group surveillance and sync triggers. |
| `/newly-detected` | All | Newly emerged threat groups filtered by IST calendar month. |
| `/groups` & `/groups/[id]` | All | Group profiles with full claimed victim rosters, aliases, MITRE ATT&CK TTPs, CVEs, tools/malware, source intelligence, and group merge. |
| `/victims` | All | Claimed victim telemetry with sector, country, and `Attacker Claim` vs `Verified Incident` lineage. |
| `/assignments` | Admin | Bulk and individual task allocation with strict Monday–Friday working-day deadlines. |
| `/my-tasks` & `/my-tasks/[id]` | All | Analyst workbench with **self-assignment** (automatic 2-working-day deadline + reviewer email notification), **AI Research Brief**, 15-point checklist, report/evidence uploads, and notes. |
| `/team` | Admin | Member management, role assignment, and pending invitation creation/revocation. |
| `/review-queue` | Admin | Independent QA sign-off queue for submitted analyst deliverables. |
| `/evidence` | All | Supporting evidence repository with upload verification and quota checks. |
| `/notifications` | All | In-app operational alerts and deadline reminders. |
| `/analytics` | All | Monthly trends, sector/country breakdowns, claimed victim counts, analyst throughput, and CSV/JSON export (`/api/analytics/export`). |
| `/source-monitor` | All | Upstream feed health monitoring. |
| `/sync-history` | Admin | Synchronization run logs and error diagnostics. |
| `/audit-logs` | Admin | Immutable append-only audit trail. |
| `/settings` | Admin | Storage, Gmail/SMTP, intelligence feed credentials, and legacy weekend deadline resolution. |

---

## 🔍 Multi-Source Threat Actor Discovery & Lineage

- **Ransomware.live API PRO (`INDEPENDENT`):** Primary live feed (`RANSOMWARE_LIVE_API_KEY`).
- **isMalicious (`DERIVED_OR_MIRRORED`):** Authenticated via `X-API-KEY: Base64(apiKey:apiSecret)` with AES-256-GCM encrypted credential storage; never double-counted as an independent discovery.
- **RansomWatch Historical Archive (`HISTORICAL_ARCHIVE`):** Controlled one-time import of archival records (`2021–2026`), isolated from live monthly discovery counts.
- **Distinct Date Architecture:** Strictly separates `firstClaimAt` (earliest public extortion claim), `firstObservedAt` (first ingested by ThreatLedger), and `importedAt` (archival import).

---

## 🚀 Quickstart & Local Setup

### 1. Prerequisites
- Node.js `v20+` or `v22+`
- PostgreSQL database

### 2. Installation
```bash
git clone <repository_url>
cd THREATLEDGER1
npm install
```

### 3. Environment Configuration
Create a `.env` file in the project root with the variables used by the application:

```env
# Base URL
NEXT_PUBLIC_APP_URL="http://localhost:3000"

# PostgreSQL Connection (Prisma)
DATABASE_URL="postgresql://user:password@127.0.0.1:5432/threatledger?schema=threatledger"

# Security & Auth
APP_ENCRYPTION_KEY="64-hex-char-aes-256-gcm-key"
JWT_SECRET="strong-random-64-char-jwt-secret"

# Threat Intelligence Feeds
RANSOMWARE_LIVE_API_KEY="your_ransomware_live_api_key"
RANSOMWARE_LIVE_BASE_URL="https://api-pro.ransomware.live"
ISMALICIOUS_API_KEY="your_ismalicious_api_key"
ISMALICIOUS_API_SECRET="your_ismalicious_api_secret"
ISMALICIOUS_BASE_URL="https://api.ismalicious.com"

# AI Copilot (Primary + Fallbacks)
GROQ_API_KEY="your_groq_primary_api_key"
GROQ_API_KEY_FALLBACK="your_groq_fallback_api_key_1"
GROQ_API_KEY_FALLBACK_2="your_groq_fallback_api_key_2"

# Email Delivery (Gmail SMTP)
GMAIL_SENDER_EMAIL="your_sender@gmail.com"
GMAIL_APP_PASSWORD="your_gmail_app_password"
```

Optional environment variables supported by specific modules:
- **GitHub Feed Monitoring:** `GITHUB_TOKEN` / `GITHUB_API_TOKEN`, `GITHUB_MONITOR_REPO`
- **Cloudflare R2 Storage:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT`
- **Supabase Staging Storage:** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_TEMP_BUCKET`
- **Custom SMTP / Resend:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `RESEND_API_KEY`
- **AI Model Override & Cron:** `GROQ_MODEL`, `CRON_SECRET`, `GMAIL_ENCRYPTION_KEY`
- **VirusTotal IOC Scanner:** `VT_API_KEY`, `VT_API_FALLBACK_KEY`

### 4. Database Setup & Development Server
```bash
npx prisma generate
npx prisma db push
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) (navigate to `/setup` on first run to create the initial Super Admin account).

### 5. Verification & Automated Test Suite
```bash
npx tsc --noEmit
npm test
```
Runs **69 tests across 25 suites** from `tests/*.test.mjs`:
- `phase1.test.mjs` — Auth, bcrypt, invites, RBAC, IST formatting
- `phase2.test.mjs` — Monthly discovery boundaries, baseline engine, group merge
- `phase3.test.mjs` — 15-point checklist, governance decoupling, private notes
- `phase4.test.mjs` — R2 object keys, extension validation, review decoupling
- `phase5.test.mjs` — Email templates, MIME attachment delivery, idempotency
- `phase6.test.mjs` — Monthly trends, CSV export escaping, quota alerts
- `phase7.test.mjs` — Storage quota tiers (70/85/95%), 900s presigned URL TTL
- `phase9_working_days_and_logo.test.mjs` — Mon–Fri deadline validation, reminder scheduling, brand logo integration
- `phase10_gmail_submission_archive.test.mjs` — Gmail SMTP submission archive & MIME dispatch
- `multi_source_discovery.test.mjs` — isMalicious Base64 auth, AES-256-GCM vault, IST month boundaries, RansomWatch historical isolation
- `vt_ioc_scanner.test.mjs` — ATT&CK TTP exclusion, IPv6/archive parsing, RBAC, durable scan jobs, engine ratings, and CSV/XLSX/ZIP exports

---

## 📜 License
Internal CTI Operational Platform — Proprietary & Confidential.
All rights reserved.
