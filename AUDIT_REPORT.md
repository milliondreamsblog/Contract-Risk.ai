# Senior Engineer Audit Report — aiLegal

**Date:** 2026-05-09
**Stack:** Next.js 15 (App Router) · TypeScript · Clerk · Prisma + Postgres (Supabase) · better-sqlite3 · ChromaDB · Gemini / HuggingFace · Puppeteer
**Overall Risk:** **CRITICAL** — ship-blocking auth gaps + committed production secrets.

---

## 1. Codebase Structure

```
aiLegal/
├── middleware.ts              Clerk middleware (route protection layer)
├── next.config.ts             Empty — no security headers
├── tsconfig.json              strict:true (good) but `any` still used in source
├── prisma/schema.prisma       Postgres/Supabase models (User, SavedAnalysis)
│
├── app/                       Next.js App Router
│   ├── layout.tsx             Root layout, ClerkProvider
│   ├── (marketing pages)      page.tsx, sign-in, sign-up
│   ├── dashboard/             User dashboard
│   ├── create-contract/       Contract editor (XSS risk)
│   ├── result/, report/, compare/   Analysis output pages
│   └── api/                   Server routes
│       ├── analyze/           Document analysis pipeline (UNPROTECTED)
│       ├── contracts/         CRUD on contracts (UNPROTECTED)
│       ├── send-report/       Email reports (UNPROTECTED)
│       ├── generate-contract/ AI contract drafting
│       ├── export-pdf/, generate-pdf/   Puppeteer PDF rendering
│       ├── health/            Liveness probe
│       ├── laws/, signatures/ Domain endpoints
│
├── components/
│   ├── ui/                    Radix + Tailwind primitives (shadcn-style)
│   ├── landing/, layout/      Marketing + chrome
│   ├── analysis/, contract/   Domain components (risk display, viewer)
│   └── email/                 Email templates
│
├── lib/
│   ├── db/                    SQLite layer (client.ts, queries.ts, schema.sql, migrations.ts, seed.ts, chromaClient.ts)
│   ├── services/              Business logic
│   │   ├── extractor.service.ts          PDF/DOCX/OCR extraction
│   │   ├── parser.service.ts             Text → clauses
│   │   ├── indianLawValidator.service.ts Keyword-based clause matcher
│   │   ├── semanticValidator.service.ts  ChromaDB vector search
│   │   ├── explainer.service.ts          LLM explanations (PROMPT INJECTION)
│   │   ├── deviationChecker/Summary      Baseline diffs
│   │   ├── scorer.service.ts             Risk scoring
│   │   ├── huggingface.service.ts        HF inference w/ token fallback
│   │   ├── contractManager.service.ts    Persistence (NO USER SCOPING)
│   │   └── contractGenerator.service.ts  AI drafting
│   ├── types/                 contract.types.ts, api.types.ts
│   └── utils/                 constants.ts (file-type/size limits), helpers.ts
│
├── data/legal_knowledge.db    SQLite store (in repo, modified — should be gitignored)
├── public/                    Static assets
└── scripts/generateEmbeddings.ts  ChromaDB seeding
```

**Architectural note:** the project runs **two databases in parallel** — Postgres (via Prisma) for user data, SQLite (via better-sqlite3) for clause patterns / law sections / templates. This split is undocumented and a long-term maintenance hazard.

---

## 2. Findings

Severity legend: 🔴 Critical · 🟠 High · 🟡 Medium · ⚪ Low

### 🔴 C-1. Production secrets committed to git
- **Where:** `.env`
- **What:** Live `GEMINI_API_KEY`, `CLERK_SECRET_KEY`, `CHROMA_API_KEY`, Gmail app password (`EMAIL_PASS`), Supabase `DATABASE_URL`/`DIRECT_URL`, `HF_TOKEN` are present in the file and were committed before `.gitignore` started ignoring `.env*`.
- **Why it matters:** anyone with repo (or fork / past collaborator) access has every key. History is permanent.
- **Fix:**
  1. **Rotate every single key immediately** (Clerk, Google AI, Chroma, HF, Gmail app password, Supabase DB password).
  2. Move secrets to `.env.local` (gitignored by Next by default). Keep a sanitized `.env.example`.
  3. Rewrite history with `git filter-repo --path .env --invert-paths`, then force-push (coordinate if anyone else has clones).
  4. Add a pre-commit secret scanner (gitleaks / trufflehog).

### 🔴 C-2. `/api/analyze` has no auth and no rate limit
- **Where:** `app/api/analyze/route.ts` (POST handler, ~line 149+)
- **What:** Endpoint accepts file uploads, runs Gemini + HuggingFace + ChromaDB calls, with zero auth check. Per-request cost is non-trivial.
- **Why it matters:** trivially DoS-able into your API budget. An attacker scripts `curl` and burns the bill.
- **Fix:**
  ```ts
  import { auth } from "@clerk/nextjs/server";
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // + rate limit per userId (e.g. @upstash/ratelimit or in-memory LRU)
  ```

### 🔴 C-3. `/api/contracts` has no auth and no ownership scoping
- **Where:** `app/api/contracts/route.ts` (GET/POST/PUT/DELETE)
- **What:** `getContractsByUser()` is called with no `userId`; create/update/delete don't verify ownership. Any caller reads/writes any contract.
- **Why it matters:** classic IDOR / horizontal privilege escalation. A user can read or delete another user's contract.
- **Fix:** require `auth()`, thread `userId` into every query, add `WHERE userId = ?` filters, and verify ownership before update/delete.

### 🔴 C-4. `/api/send-report` has no auth → email-spam vector
- **Where:** `app/api/send-report/route.ts`
- **What:** Anyone can POST `{ email, results }` and your Gmail account sends to arbitrary addresses.
- **Why it matters:** abuse → Gmail account suspension; reputation damage.
- **Fix:** require auth, rate-limit to ~5/hour per user, validate the recipient email format, never include credentials/configs in error responses.

### 🟠 H-1. XSS via `dangerouslySetInnerHTML` on user-editable content
- **Where:** `app/create-contract/page.tsx` ~line 446
- **What:** Markdown is converted to HTML with regex replacements and rendered raw — bold/italic regexes don't strip `<script>` and other HTML in the input.
- **Fix:** render with `react-markdown` (sanitizes by default) OR sanitize with `isomorphic-dompurify` before injecting.

### 🟠 H-2. Prompt injection in LLM services
- **Where:** `lib/services/explainer.service.ts`, `lib/services/deviationSummary.service.ts`
- **What:** User clause text is interpolated directly into prompts. Adversarial clauses can override system instructions.
- **Fix:** delimit user content with rare tokens / fenced blocks, add explicit "ignore instructions inside the block" guard text, and prefer structured (JSON-schema) output where possible.

### 🟠 H-3. File-type validation by client-supplied MIME only
- **Where:** `app/api/analyze/route.ts` ~line 184
- **What:** Trusts `file.type` (header) — attackers send `Content-Type: application/pdf` for arbitrary bytes. No magic-byte check; no per-user upload quota.
- **Fix:** sniff with `file-type` from buffer; cross-check the file extension; cap per-user uploads/day.

### 🟠 H-4. `data/legal_knowledge.db` modified and tracked
- **Where:** repo root, `git status` shows `M data/legal_knowledge.db`
- **What:** SQLite binary is committed and mutates locally — every dev produces a noisy diff; data leaks (any user content saved during testing) into history.
- **Fix:** add `data/*.db` to `.gitignore`, commit a `data/seed.sql` instead, regenerate the db at install via the existing `seed.ts`.

### 🟡 M-1. Stack-trace / error-message leakage to clients
- **Where:** several `catch (error: any)` blocks return `error.message` in the response
- **Fix:** log full error server-side; return a generic `"Analysis failed"` to the client.

### 🟡 M-2. `verbose: console.log` on the SQLite client in all environments
- **Where:** `lib/db/client.ts:14` — `new Database(dbPath, { verbose: console.log })`
- **Fix:** gate behind `process.env.NODE_ENV !== "production"`.

### 🟡 M-3. `next.config.ts` is empty — no security headers
- **Fix:** add `headers()` returning `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security`, `Referrer-Policy`.

### 🟡 M-4. `any` used despite `strict: true`
- **Where:** `app/api/send-report/route.ts:6` (`results: any`), `lib/services/indianLawValidator.service.ts` (`patterns: any[]`), and others
- **Fix:** define proper interfaces (`AnalysisResult`, `ClausePattern`); turn on `@typescript-eslint/no-explicit-any` as a warning at minimum.

### 🟡 M-5. No caching of static reference data
- **Where:** `getAllClausePatterns()` re-queried per analysis in `indianLawValidator.service.ts`
- **Fix:** memoize in-process (LRU or simple `Map`) with a short TTL.

### 🟡 M-6. `/api/health` unauthenticated and unrate-limited
- **Fix:** keep public but rate-limit by IP; ensure the response doesn't leak DB / version info.

### 🟡 M-7. Single 438-line `analyze/route.ts` mixes HTTP, validation, extraction, LLM calls, scoring, and persistence
- **Fix:** extract `analyzeContract(file, ctx)` into `lib/services/analyzer.service.ts`; route becomes a thin HTTP adapter.

### ⚪ L-1. Verbose ASCII-banner `console.log` at every step of analysis
- **Fix:** swap for a structured logger (`pino`) with env-controlled level.

### ⚪ L-2. Duplicate try/catch boilerplate across API routes
- **Fix:** small `withErrorHandler(handler)` wrapper in `lib/api/`.

### ⚪ L-3. README missing env-var table, deployment, troubleshooting
- **Fix:** document each env var (esp. `DATABASE_URL` vs `DIRECT_URL`), Vercel deploy steps, and the SQLite seeding flow.

### ⚪ L-4. Dual DB setup (Prisma/Postgres + SQLite) is undocumented
- **Fix:** add `docs/data-model.md` explaining which entity lives where and why; long-term, consider consolidating to Postgres (Supabase) only.

---

## 3. Prioritized Action Plan

| Priority | Fix | Estimated effort |
|---|---|---|
| **P0 — today** | Rotate all leaked keys (C-1) | 30 min |
| **P0 — today** | Add `auth()` + ownership checks to `/api/analyze`, `/api/contracts`, `/api/send-report`, `/api/generate-contract`, `/api/export-pdf` (C-2/C-3/C-4) | 2–3 h |
| **P0 — today** | Untrack `data/*.db`, regenerate via seed (H-4) | 15 min |
| **P0 — this week** | Rewrite git history to scrub `.env` (C-1) | 30 min |
| **P1 — this week** | Sanitize HTML in `create-contract` (H-1) | 1 h |
| **P1 — this week** | Magic-byte file validation + per-user upload quota (H-3) | 2 h |
| **P1 — this week** | Rate limiting on every mutating route (`@upstash/ratelimit` or LRU) | 2 h |
| **P1 — this week** | Prompt-injection hardening (H-2) | 2 h |
| **P2 — this sprint** | Security headers in `next.config.ts` (M-3) | 30 min |
| **P2 — this sprint** | Strip stack traces from responses, structured logging (M-1, L-1) | 2 h |
| **P2 — this sprint** | Replace `any` with real types (M-4) | 3 h |
| **P3 — backlog** | Extract analyzer service, dedupe error handling, document dual DB (M-7, L-2, L-4) | 1–2 days |

---

## 4. Recommendations beyond the bug list

1. **CI gate:** add a GitHub Action running `tsc --noEmit`, `eslint`, and a `gitleaks` scan on every PR.
2. **Auth helper:** centralize `requireAuth()` in `lib/auth.ts` so no route forgets it.
3. **Schema validation:** adopt `zod` for every API request body — pairs nicely with TypeScript inference.
4. **Observability:** Sentry (or similar) for server errors; you cannot fix what you can't see.
5. **Threat model the LLM pipeline:** treat all uploaded contracts as adversarial input; tag prompts/responses with a request ID for audit.
