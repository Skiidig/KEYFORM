# KEYFORM — Overnight Hardening & Polish Handover

Branch: `polish/keyform-overnight`, based on `main` @ `6d927d9` (main untouched, never pushed/deployed).

## Skills Applied

Loaded and followed:

- `C:\Users\Skidig\.agents\skills\tdd\SKILL.md` (Red → Green; repo-adapted to existing Node/CDP checks — no new dependencies)
- `C:\Users\Skidig\.agents\skills\systematic-debugging\SKILL.md` (root-cause first on failures/budget overruns)

Hermes skill-registry equivalents also consulted via `skill_view`:

- `C:\Users\Skidig\AppData\Local\hermes\skills\software-development\test-driven-development\SKILL.md`
- `C:\Users\Skidig\AppData\Local\hermes\skills\software-development\systematic-debugging\SKILL.md`

`supabase` / `supabase-postgres-best-practices` were not loaded.

## Commits

1. `2d5f41e` `fix(verify): enforce LF for audio JSON and add verify:all runner`
2. `e80c544` `fix(runtime): add error boundaries, image fallback frames, and semantic landmarks`
3. `f552517` `fix(runtime): re-tier on 767px resize and drop dead shadow-map path`
4. `4b613d2` `chore(a11y,seo): simplify control semantics, add deploy headers, robots, and regression coverage`
5. `test(verify): report eight responsive viewports in browser summary` (Phase 5 fix)
6. Final docs commit: this handover file

Local `main` remains at `6d927d97f92091723dbdcae8e51b9759e4dcda4d`. No push, no deploy, no dependency or lockfile changes.

## Bundle & Asset Metrics

Measured with Node `zlib.gzipSync(bytes, { level: 9 })`; final evidence in `.tmp/p0-evidence/assets.json`.

| Item | Baseline (`main`) | Final | Limit |
|---|---:|---:|---:|
| Initial entry JS `index-*.js` | 89,925 B | **89,758 B** (`index-CqCok8j_.js`) | ≤ 90,000 B (**242 B headroom**) |
| CSS `index-*.css` | 70,069 raw / 14,302 gz-9 | 70,388 raw / **14,376 gz-9** | — |
| `viewportAdapter-*.js` (lazy 3D) | 738,098 raw / 192,467 gz-9 | 737,732 raw / **192,281 gz-9** | — |
| `viewportLifecycle-*.js` | 4,257 / 1,974 | 4,257 / **1,975** | — |
| `buildConfigRuntime-*.js` | 3,709 / 1,634 | 3,709 / **1,634** | — |
| `digest-*.js` | 260 / 209 | 260 / **209** | — |
| `DesignSystemPreview-*.js` | 19,827 / 5,784 | 18,747 / **5,404** | — |
| `SwitchLabInteractive-*.js` | 7,769 / 2,871 | 7,769 / **2,872** | — |
| `SwitchLabAudioPanel-*.js` | 11,696 / 4,181 | 11,696 / **4,182** | — |
| Aggregate lazy 3D runtime | — | **196,099 B** | ≤ 220,000 B |

- Intermediate budget events: Batch 2 pre-trim **90,642 B** (trimmed unused registry data); Batch 4 full APG **90,120 B** (fallback applied).
- Assets verified: **172**; `runtimeFiles: 9`; `distBytes: 16,461,032`; audio `18` files / `341,600 B`.

## Verification Matrix (`npm run verify:all`, exit 0)

| Suite | Exit | Result |
|---|---:|---|
| `npm run typecheck` | 0 | PASS |
| `npm run build` | 0 | PASS |
| `npm run verify:assets` | 0 | PASS — 172 assets; canonical/`og:*`/`twitter:*`/favicon; `public/robots.txt`; `vercel.json` cache + security headers; CSP absent; entry budget |
| `npm run verify:browser` | 0 | PASS — 8 viewports (`1440`, `1024`, `768`, `440`, `390`, `320`, `3440×1440`, `375×667`), static-first network, keyboard/ARIA, clipboard-denied, FallbackFrame 404, curve placeholder, error boundaries + reload recovery |
| `npm run verify:runtime -- --strict` | 0 | PASS — 21 assertions incl. 767px resize re-tier |
| `npm run verify:mechanics` | 0 | PASS — 74/74 fixture assertions |
| `npm run verify:kf005` | 0 | PASS — 33/33 |
| `npm run verify:kf006a` | 0 | PASS — 26/26 |
| `npm run verify:kf008b` | 0 | PASS — 19 assertions |

Preview server is launched by `tests/scripts/verify-all.mjs` and killed in `finally` on success or failure; ports `4185`/`4191` were free after all runs.

## Rollbacks & Adaptations

- **F-04 budget fallback:** Full APG roving-tabindex/aria-controls implementation in `SegmentedControl` + `SwatchSelector` measured **90,120 B** (+365 B gzip-9; mapped raw deltas: SwatchSelector +370, SegmentedControl +361, BuildStudio +143, SwitchLab +67), exceeding the 90,000 B gate. Rolled back to the permitted fallback: native `<button type="button" aria-pressed>` in `role="group"` containers, `role="region"` + `aria-label` panels (`Build Studio configuration`, `Switch details`), CSS selected-state selectors moved from `aria-selected` to `aria-pressed`, tests updated to Tab/Enter native keyboard semantics. Final entry is 89,758 B.
- **Entry budget offset (Batch 2):** To absorb F-05/F-14 additions under the 75 B baseline headroom, pruned 12 unreferenced `KF003B_ASSETS` registry records (`A02`, `A04a`–`A04c`, `A07a`–`A07d`, `H02`, `C02`, `C02Mobile`, `OR01`), narrowed `ShotId`, and removed unused `ART_002A_BASE`. No media files were deleted or modified; all 172 inventory assets remain verified.
- **F-01 CRLF:** Added `public/audio/**/*.json text eol=lf`; `public/audio/kf01-v2/manifest.json` is now LF on disk and index, 20,083 B.
- **F-09 resize re-tier:** `NativeStage` `ResizeObserver` now re-evaluates `matchMedia('(max-width: 767px)')` after first presentation, guarded by `qualityRevision`. Manual activation, MSAA, and context-restore policy untouched. Test race with async legend swap fixed via `decodedBitmaps` probe instrumentation.
- **F-11 dead shadow path:** Removed `setShadows()` and shadow-map config from `lighting.ts`; documented contact-shadow-only rig inline. Rendered output unchanged (all visual/runtime suites pass).
- **F-14 semantics:** `<main tabIndex={-1}>`; footer moved outside `<main>` (verified adjacent flow, 0px gap, 0 horizontal overflow across 8 viewports); non-null curve placeholder (`min-height: 260px`) prevents footer shift; `ViewportHost` `onError` renders `FallbackFrame`; stray eslint-disable removed.
- **F-07/F-08:** `vercel.json` immutable cache rules added for `/media/kf003b/(.*)`, `/media/kf-art-002a/(.*)`, `/media/kf-008a/(.*)`; baseline security headers `X-Content-Type-Options: nosniff` + `Referrer-Policy: strict-origin-when-cross-origin`; no CSP. `public/robots.txt` added (`User-agent: *` / `Allow: /`).
- **Clipboard denial:** `BuildStudio` now checks `document.execCommand('copy')` boolean; denied/failed copy shows `Build code ready: <code>` instead of claiming success.

## Phase 5 Audit Results

- `git diff --check main...HEAD` exit 0; no whitespace/CRLF errors.
- No ignored or protected path (`.env.local`, `.tmp/`, `.impeccable/`, `img-generate/`, `raw-renders/`, `.vercel/`, `.commandcode/`) appears in commits; owner ignored files retain original mtimes. `.tmp/` contains only ignored test evidence regenerated by verification scripts.
- Fixed test summary text: `smoke-production.mjs` now reports "eight responsive viewports" (was "six").
- Re-ran `npm run verify:all` after the fix: exit 0, all suites green; working tree clean; no lingering `node.exe` or preview listeners.
- OWNER-REVIEW scope untouched: no deletion of 56 unused kf003b media files or `encoder-macro` GLB; no F-09/F-10 policy changes; no token/ultrawide/audio-copy/notices/CSP edits.

## Morning Review Items

1. Confirm the F-04 fallback semantics are acceptable for the design system (native toggle buttons with `aria-pressed` instead of tablist/tabpanel APG with arrow keys). Re-enabling full APG requires ~365 B gzip-9 headroom relief elsewhere.
2. Confirm pruning the 12 unreferenced `KF003B_ASSETS` registry records is acceptable (media files and inventory untouched; registry now only covers visitor-referenced shots).
3. Optional cleanup: `configureForHeroSwitch()` in `src/runtime/three/lighting.ts` remains an unused pre-existing API (left untouched to keep F-11 scope tight).
4. Optional polish: local `serve-dist.mjs` serves `/robots.txt` as `application/octet-stream` (no `.txt` MIME mapping); production Vercel serves `text/plain`. `verify:assets` asserts status 200 + exact body.
5. Note: header behavior in `vercel.json` is verified statically in `verify:assets`; live Vercel behavior was not exercised (no deploy by design).
