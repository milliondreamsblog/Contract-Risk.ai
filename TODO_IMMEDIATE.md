# Immediate Action Plan — aiLegal

**Created:** 2026-05-09
**Reference audit:** `AUDIT_REPORT.md`

> **Audit corrections after closer inspection:**
> - `.env` was **never committed** (`git log --all -- .env` is empty). C-1 in the audit downgraded from Critical-rotate-everything to **just keep it that way**. No history rewrite needed.
> - `middleware.ts` **does** call `auth.protect()` on all non-public routes. C-2/C-3/C-4 in the audit are not "no auth" — they're **"no ownership scoping inside handlers."** Still critical (IDOR), but the framing shifts: you don't add `auth()` calls, you wire `userId` through.

---

## Order of execution (top→bottom = earliest→latest)

The order matters: cheap/safe wins first so a broken later step doesn't block them.

### ✅ Step 1 — Untrack `data/legal_knowledge.db` (10 min)

**Why:** the file is currently tracked (`git ls-files` confirms) and shows as `M` in `git status`. Every dev / every analysis run will dirty the diff. Worse, any saved test data lands in history.

**Do:**
```bash
# 1. add ignore rule
echo "" >> .gitignore
echo "# local SQLite stores" >> .gitignore
echo "data/*.db" >> .gitignore
echo "data/*.db-journal" >> .gitignore

# 2. stop tracking the file but keep it on disk
git rm --cached data/legal_knowledge.db

# 3. commit
git add .gitignore
git commit -m "chore: untrack local sqlite db"
```

**Verify:** `git status` should be clean afterward; `data/legal_knowledge.db` should still exist on disk.

> **Make sure your seeders are reproducible** before doing this — `npm run seed` and `npm run generate-embeddings` should fully rebuild the file from sources. Run them once locally to confirm.

---

### ✅ Step 2 — Confirm `.env` is safe (5 min)

**Why:** the audit assumed it was leaked. It isn't. Just verify and move on.

**Do:**
```bash
git log --all --full-history -- .env       # must be empty
git ls-files | grep -E "^\.env$"           # must be empty
```

If either returns results, **then** rotate keys and use `git filter-repo`. Otherwise, just create a sanitized example for new contributors:

```bash
# .env.example — copy your .env, replace each value with a placeholder, commit it
```

---

### ✅ Step 3 — Fix the IDOR by threading `userId` from Clerk (1–2 h)

**Root cause:** `lib/services/contractManager.service.ts:69` does `data.userId || 'default'`. Every contract gets `userId = 'default'`. `getContractsByUser()` is called with no argument anywhere. So all contracts are shared across all users.

**Plan:**

**3a.** Make `userId` required in the service:
```ts
// lib/services/contractManager.service.ts
export function createContract(data: {
    userId: string;                  // required, not optional
    title: string;
    content: string;
    status?: 'draft' | 'final';
    templateId?: string;
}): Contract {
    // remove the `|| 'default'` fallback at line 69
    stmt.run(id, data.userId, data.title, ...);
}

export function getContractsByUser(userId: string): Contract[] { ... }   // require it
export function getContractById(id: string, userId: string): Contract | null {
    // add `WHERE user_id = ?` guard
}
export function updateContract(id: string, userId: string, patch: ...): Contract | null { ... }
export function deleteContract(id: string, userId: string): boolean { ... }
```

**3b.** Pull `userId` from Clerk in every handler in `app/api/contracts/route.ts`:
```ts
import { auth } from "@clerk/nextjs/server";

export async function GET(request: NextRequest) {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    // ...
    const contracts = getContractsByUser(userId);
    // for getContractById:
    const contract = getContractById(id, userId);  // returns null if not owned
}
```
Same pattern in POST/PUT/DELETE.

**3c.** Migrate any existing rows with `user_id = 'default'`:
```sql
-- run once via tsx or a small migration script
DELETE FROM contracts WHERE user_id = 'default';   -- or assign to your own clerkUserId
```

**3d.** Repeat for any other service that has the same `|| 'default'` pattern. Grep for it:
```bash
# (use the Grep tool, but for the plan: search for 'default' fallback userIds)
grep -rn "userId || 'default'" lib/
grep -rn "user_id = 'default'" lib/
```

**Done when:** logging in as a new Clerk user shows zero contracts; creating one and switching users hides it.

---

### ✅ Step 4 — Stop leaking error messages to clients (30 min)

**Where:** every `catch (error: any)` in `app/api/**/route.ts` returns `error.message`.

**Do:** add `lib/api/errors.ts`:
```ts
export function safeError(action: string, error: unknown) {
    console.error(`[API] ${action} failed:`, error);
    return Response.json(
        { success: false, error: `Failed to ${action}` },
        { status: 500 }
    );
}
```
Replace each catch block with `return safeError("create contract", error);`. Generic message to client, full detail server-side.

---

### ✅ Step 5 — Sanitize the markdown render in `create-contract` (45 min)

**Where:** `app/create-contract/page.tsx:446` — `dangerouslySetInnerHTML` with regex-converted user content.

**Do:**
```bash
npm i react-markdown remark-gfm
```
```tsx
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

<ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
```
Delete the regex chain and the `dangerouslySetInnerHTML` div.

**Verify:** paste `**<script>alert(1)</script>**` into a contract — it should render as literal text, not execute.

---

### ✅ Step 6 — Rate-limit the expensive routes (1 h)

**Where:** `/api/analyze`, `/api/send-report`, `/api/generate-contract`. These hit Gemini/HF/SMTP and cost money.

**Quick option** (no infra) — in-memory LRU keyed by `userId`:
```ts
// lib/api/rateLimit.ts
const buckets = new Map<string, { count: number; reset: number }>();

export function checkRateLimit(key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || b.reset < now) {
        buckets.set(key, { count: 1, reset: now + windowMs });
        return true;
    }
    if (b.count >= max) return false;
    b.count++;
    return true;
}
```
Use it:
```ts
if (!checkRateLimit(`analyze:${userId}`, 10, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 });
}
```

**Long term:** swap for `@upstash/ratelimit` once you're on Vercel + Upstash Redis (the in-memory map dies on serverless cold starts).

**Limits to start with:**
- `/api/analyze`: 10/hour/user
- `/api/send-report`: 5/hour/user
- `/api/generate-contract`: 20/hour/user

---

### ✅ Step 7 — Validate uploads by magic bytes, not MIME (45 min)

**Where:** `app/api/analyze/route.ts:184` trusts `file.type`.

**Do:**
```bash
npm i file-type
```
```ts
import { fileTypeFromBuffer } from "file-type";

const buffer = Buffer.from(await file.arrayBuffer());
const detected = await fileTypeFromBuffer(buffer);

const allowed = ["application/pdf", "image/png", "image/jpeg",
                 "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
if (!detected || !allowed.includes(detected.mime)) {
    return NextResponse.json({ success: false, error: "Unsupported file" }, { status: 400 });
}
```
For `.txt` files `file-type` returns nothing — handle that branch separately by checking the extension AND that the buffer is valid UTF-8.

---

### ✅ Step 8 — Add security headers in `next.config.ts` (20 min)

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    async headers() {
        return [{
            source: "/(.*)",
            headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "X-Frame-Options", value: "DENY" },
                { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
                // start with report-only CSP, tighten over time
                { key: "Content-Security-Policy-Report-Only",
                  value: "default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://*.clerk.accounts.dev https://*.clerk.com" },
            ],
        }];
    },
};
export default nextConfig;
```
Watch the browser console for CSP violations during a normal session, then move to enforcing CSP once it's clean.

---

### ✅ Step 9 — Centralize `requireAuth()` so future routes can't forget (15 min)

```ts
// lib/api/auth.ts
import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

export async function requireAuth() {
    const { userId } = await auth();
    if (!userId) {
        return { userId: null, response: NextResponse.json(
            { success: false, error: "Unauthorized" }, { status: 401 }
        ) };
    }
    return { userId, response: null };
}
```
Use as:
```ts
const { userId, response } = await requireAuth();
if (response) return response;
// userId is now string (non-null)
```

---

## Summary table

| #  | Task                                          | Effort | Severity |
|----|-----------------------------------------------|--------|----------|
| 1  | Untrack `data/*.db`                            | 10 min | High     |
| 2  | Verify `.env` not in history                  | 5 min  | (sanity) |
| 3  | Thread `userId` through contracts (IDOR fix)  | 1–2 h  | Critical |
| 4  | Generic error responses                       | 30 min | Medium   |
| 5  | Sanitize markdown render (XSS)                | 45 min | High     |
| 6  | Rate-limit `/analyze`, `/send-report`, etc.   | 1 h    | High     |
| 7  | Magic-byte file validation                    | 45 min | High     |
| 8  | Security headers in `next.config.ts`          | 20 min | Medium   |
| 9  | `requireAuth()` helper                        | 15 min | Medium   |

**Total:** ~5–7 hours focused work.

---

## What's deliberately NOT in this immediate plan

These are real issues but can wait — keep them on the backlog (full detail in `AUDIT_REPORT.md`):

- Prompt-injection hardening in `explainer.service.ts` / `deviationSummary.service.ts` (Step 5–6 of next sprint)
- Splitting `analyze/route.ts` into a service layer (refactor, no security impact today)
- Replacing remaining `any` types
- Caching `getAllClausePatterns()`
- Picking one DB (Postgres or SQLite) and consolidating

---

## How to verify the whole batch is done

1. Log in as user A → create contract `X`. Log in as user B → cannot see or fetch `X` (Step 3).
2. Paste `<script>alert(1)</script>` into a contract → renders as text, no alert (Step 5).
3. Curl `/api/analyze` 11 times in an hour → 11th returns 429 (Step 6).
4. `curl -X POST /api/analyze -F "file=@malware.exe;type=application/pdf"` → 400 (Step 7).
5. `curl -I https://localhost:3000` → see `X-Frame-Options`, `X-Content-Type-Options`, etc. (Step 8).
6. `git status` clean after a fresh analysis run (Step 1).
7. Trigger a server error → response says `"Failed to create contract"`, not a stack trace (Step 4).
