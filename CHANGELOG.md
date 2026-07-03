# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.6.0] - 2026-07-03

**Retrofit-fix support.** Solves the class of problem where a property was set up with an earlier-version template (wrong `dataLayerFlavor`, pre-v1.5 `guidedEvent` value, etc.) and the consultant couldn't fix it in place — `sync_property_catalog` used to skip every existing resource by name. **Tool count unchanged: 28.**

### Added

- **`resourceUpdateMode` param on `sync_property_catalog`.** Two values:
  - `"skip"` *(default)* — pre-v1.6 behavior. Only add missing DEs/rules; leave existing untouched.
  - `"update"` — **PATCH** existing DEs' settings in-place to match the current template (resource IDs preserved so library refs stay valid until the next build). The page-load rule is **DELETE+re-CREATED** (rule component-level PATCH is deferred as a v1.7 feature; the current MVP replaces the whole rule).
- **`dataLayerFlavor` + `gtmEventName` params on `sync_property_catalog`.** Threaded through to both the create and update paths, so update-mode PATCHes generate flavor-appropriate DE source code.

### Why this exists

Real-site testing surfaced the workflow gap: a first setup uses defaults (`dataLayerFlavor: "ceddl"`), turns out the site is GTM push-based, second call with correct flavor `dataLayerFlavor: "gtm"` reports every DE as "already existed" and skips them. The property stayed broken because the tool had no notion of "update to current template." Now it does.

### Behavior notes

- **PATCHed DEs preserve their resource IDs.** Any library that already references the DE keeps working with the previously-published revision. The updated head is picked up on the NEXT `create_dev_library` call (revision-model semantics).
- **The page-load rule is deleted + recreated with a new resource ID.** Any library that referenced the old rule ID must be rebuilt via `create_dev_library`.
- **Only the standard catalog is touched.** Custom DEs and custom rules the consultant added via the Reactor UI are never affected by sync — `sync_property_catalog` only knows about the resources the MCP itself generates.
- **`resourceUpdateMode: "skip"` is unchanged from v1.5** — fully backward-compatible, existing scripts don't need changes.

### Not in this release (deferred to v1.7)

- **`resourceUpdateMode: "recreate"`** — DELETE + CREATE for DEs. Riskier because DELETE on a DE currently referenced by a published library revision has tenant-specific semantics we haven't tested. PATCH covers the common case.
- **Rule component-level PATCH** — updating a specific rule_component (e.g. just the Send Event action's settings) without touching the rest of the rule. Would preserve rule IDs. Deferred until we have a use case that needs to preserve custom conditions on a standard rule.
- **`resourceUpdateMode` on `setup_target_websdk` orchestrator** — currently only exposed via `sync_property_catalog`. Adding it to the full orchestrator is straightforward; adding when a real use case appears.

### Migration notes

- Fully backward-compatible. Every pre-v1.6 caller works unchanged (`resourceUpdateMode` defaults to `"skip"`).
- To fix a property broken by pre-v1.5 templates (wrong `guidedEvent` value, CEDDL paths on a GTM site, etc.), call `sync_property_catalog` with `resourceUpdateMode: "update"` + your current flavor + paths. Then re-run `create_dev_library` to publish.

---

## [1.5.0] - 2026-07-03

Real-site hardening release. Three fixes prompted by live-testing the v1.4 setup against `luma.enablementadobe.com` from CX Coworker: the Send Event action was leaving the guided-event radio unselected in the Tags UI, no display notification was firing for Target impression tracking, and the data-layer support was CEDDL-only despite most real enterprise sites using GTM push-based dataLayers. **Tool count unchanged: 28. Test count: 64 → 83.**

### Fixed — Guided event schema

- **`guidedEvent` values now match what Adobe's Tags UI expects.** The extension source (adobe/reactor-extension-alloy, `sendEventView.jsx`) reveals the radio group binds to `guidedEvent: "fetch" | "collect"`. Pre-v1.5 we sent `"personalizationRequest"` / `"analyticsRequest"` — the settings persisted correctly but the UI radio showed empty. The alloy runtime silently defaulted to personalization behavior, so activities usually still worked; the visual "unselected radio" was the tell. Public API remains `GuidedEventMode = "personalizationRequest" | "analyticsRequest"` — the mapping to UI values is now handled internally.
- **`sendDisplayEvent: true` added to Send Event settings** for personalization mode. Required for Target impression reporting on auto-rendered offers. Previously omitted, so auto-render worked but impression counts under-counted (Adobe Target auto-tracks display for HTML/JSON offers only when this flag is set OR the client manually fires `sendEvent({propositions})` after rendering).

### Added — Data-layer flavor support

- **`dataLayerFlavor` param on `setup_target_websdk`** (and threaded through `standardDataElements` + orchestrator + discovery). Four flavors:
  - `"ceddl"` *(default, pre-v1.5 behavior)* — flat `digitalData.*` JS Variable DE. Right choice for Adobe-canonical CEDDL sites.
  - `"gtm"` — push-based `dataLayer[]` traversal via custom-code DE. The DE walks `dataLayer[]` newest-first looking for entries matching `gtmEventName` (default `"pageView"`), then reads `pageNamePath` as a sub-path inside that event. Fixes the entire class of sites migrated from GTM.
  - `"acdl"` — Adobe Client Data Layer via `getState(path)` with a walk-array fallback. Works with the ACDL Helper extension OR the standalone `adobeDataLayer` library.
  - `"custom"` — `pageNamePath` / `crmIdPath` treated as literal JS expressions. Escape hatch for bespoke conventions.
- **`gtmEventName` param** — event-name filter for GTM flavor. Defaults to `"pageView"`. Common alternatives: `"page_view"`, `"gtm.load"`.
- **New template helpers** (`deGtmDataLayerLookup`, `deAcdlLookup`) generate the flavor-specific custom-code DE source. Both are exported for consultants who want to build additional flavor-aware DEs.
- **`discover_site` now catches push-based dataLayers.** Pre-v1.5 the regex only matched `dataLayer = […]` (assignment); real GTM-migrated sites use `dataLayer.push(…)`. New regex catches `.push()`, `dataLayer[…]` indexing, and the assignment form.
- **`discover_site.recommended_setup` now includes `dataLayerFlavor` + optional `gtmEventName`**, so consultants can thread the discovery output directly into `setup_target_websdk` without translation.

### Test infrastructure

- **19 new tests** in `tests/data-layer-flavor.test.ts` (83 total, up from 64):
  - Guided-event mode → UI value mapping (`personalizationRequest → fetch`, `analyticsRequest → collect`)
  - `sendDisplayEvent` default logic + override
  - Flavor branching in `standardDataElements` for all 4 flavors
  - Runtime execution of GTM lookup code in a `vm.Context` — verifies the generated code actually returns the right value against a synthetic Luma-style push
  - Runtime execution of ACDL lookup with `getState()` + array-walk fallback
  - `discover_site` GTM detection against a synthetic push-based site

### Real-site validation (Luma via CX Coworker)

Live-tested via CX Coworker against `luma.enablementadobe.com`. Surfaced 3 bugs, all fixed in this release:

1. **Guided event radio unselected in Tags UI** — my documentation for the field values was wrong; verified against the extension source and corrected.
2. **No display notification** — added `sendDisplayEvent: true` for personalization mode.
3. **Data elements pointing at ghost paths** — Luma uses GTM push-based `dataLayer`, not CEDDL `digitalData`. Full flavor support added.

### Migration notes

- **Fully backward-compatible for CEDDL sites.** `dataLayerFlavor` defaults to `"ceddl"`; pre-v1.5 setups continue to generate identical DE source code. Existing v1.4.x properties don't need updating.
- **For pre-v1.5 properties with the wrong `guidedEvent` value**: delete the page-load rule via the Tags UI and re-run `sync_property_catalog`, OR use `setup_target_websdk` on a fresh property. The old value is harmless (Reactor accepts it and alloy defaults to fetch mode) but the UI will show the radio unselected.
- **For GTM sites previously set up with `pageNamePath: "digitalData.page.pageInfo.pageName"`**: same remediation — delete the rule + DEs, re-run with `dataLayerFlavor: "gtm"` and `pageNamePath: "page.name"` (relative to the pushed event).

---

## [1.4.1] - 2026-07-01

Hygiene release. No new tools, no behavior changes for end users. **Tool count unchanged: 28.**

### Changed

- **Reactor + Edge Metadata clients now enforce a 30s fetch timeout.** Both `reactorRequest` and `edgeMetadataRequest` wrap their `fetch` calls in an `AbortController` that fires at `timeoutMs` (default 30000, per-call override via the new `timeoutMs` option). On timeout the error message is explicit: `Reactor API GET /... timed out after 30000ms`. Previously a hung Adobe API response would block the MCP indefinitely with no diagnostic.
- **VERSION is now read from `package.json` at module load.** New `src/version.ts` resolves `../package.json` via `fs.readFileSync` (TypeScript's `rootDir: "./src"` config blocks the JSON-import path; the fs approach works in both compiled `build/` and `tsx`-direct execution). Eliminates the 3-file-edit-per-release anti-pattern — bumping `package.json` is now sufficient.

### Why this is two changes in one release

Both are pure-hygiene quality-of-life improvements that landed in one session. Bundling them into a single PR/release keeps the release-cadence overhead low. Future releases should still prefer one substantive change per PR.

---

## [1.4.0] - 2026-07-01

The "at.js → Web SDK migration toolkit" release. Five new tools that turn an at.js site URL into a consultant-grade migration deliverable: analysis report, runbook, one-shot orchestrator, compatibility shim, and verification diff. Plus the first automated test suite (64 tests) and a CI gate on every push/PR. **Tool count: 23 → 28** across 9 groups.

### Added — at.js migration toolkit

- **`analyze_atjs_implementation`** — static-fetch analyzer specifically scoped to at.js sites. Detects at.js version (via versioned filename OR Reactor extension package marker `adobe-target-v2` for Tags-bundled deployments), parses `targetGlobalSettings` from inline HTML AND from the Tags bundle's `targetSettings:{...}` extension block, catalogs mboxes (declarative DOM + inline call sites + user-provided), classifies prehiding (whole-body vs scoped), detects A4T linkage, and returns a setting-by-setting at.js → Web SDK / Datastream mapping table with confidence levels. Augments via `knownMboxes` (network capture) and `targetGlobalSettings` (browser console). New `tags_bundle` follow-fetch handles the common enterprise pattern where at.js lives inside the Tags JS bundle, not the inline HTML.
- **`generate_atjs_migration_runbook`** — composes the analyzer with a Markdown renderer to produce a consultant-grade migration deliverable (~18KB). 8 sections: executive summary with effort estimate and analysis confidence, current-state inventory, mapping table with confidence labels, concrete copy-pasteable `setup_target_websdk` call, 5-phase migration plan (Prepare → Create → Staging → Cutover → Cleanup), per-site decisions checklist, post-cutover verification checklist, raw-analysis appendix.
- **`migrate_atjs_to_websdk`** — one-shot orchestrator. Defaults to `dryRun: true` (zero tenant writes) — returns the analysis + runbook + the EXACT `setup_target_websdk` parameters that would be sent. Set `dryRun: false` to actually create the Web SDK foundation. Refuse-to-run guards on missing client code and on migration blockers (e.g. at.js 1.x EOL) unless `forceBlockers: true`.
- **`generate_atjs_compat_shim`** — generates a standalone runtime JS shim (~11KB, IIFE, no deps) that defines `window.adobe.target.*` (`getOffer`, `applyOffer`, `getOffers`, `applyOffers`, `trackEvent`, `triggerView`, `getOfferAndApply`) and routes every call through `alloy("sendEvent", ...)` under the hood. Lets large sites keep their existing at.js call sites working while the underlying delivery flips to Web SDK — the differentiator for sites that can't refactor hundreds of mbox call sites in one PR. Translates Web SDK propositions ↔ at.js offers (HTML/JSON/redirect/default schemas). Warns at runtime when called with a mbox not in the analyzer's catalog. `?target_shim_debug=1` URL flag enables verbose console logging.
- **`diff_atjs_vs_websdk_implementation`** — cross-implementation verification. Takes the at.js URL + the Tags property ID and runs 9 checks comparing the two sides: Web SDK extension installed, datastream wired, Target service enabled, client code parity, domain coverage (with subdomain suffix-match), page-load Send Event rule present, A4T parity when expected, mbox strategy reminder, standard DE catalog completeness. Returns a graded report (A–F with severity-floored grading: any critical fail caps at F). Pure read — no tenant writes.

### Added — Test infrastructure

- **`tests/` directory populated** with 5 test files exercising every new v1.4 module — 64 tests across 21 suites, ~1.6s runtime. Uses Node's built-in `node:test` runner via `tsx --test`. Each suite spins up a local HTTP server with synthetic at.js fixtures (no live network dependencies); the compat-shim suite additionally executes the generated JS in a sandboxed `vm` context to verify runtime behavior. Pre-v1.4 the `tests/` directory existed but was empty — every assertion lived in scratchpad scripts that disappeared between sessions.
- **CI gate on `npm test`** — `.github/workflows/ci.yml` now runs lint + build + test on every push to `main` and every pull request (Node 20 + 22 matrix). Hard rule #5 (`npm run build` must exit 0 before commit) is now enforced by GitHub Actions, not just by humans.

### Schema-correction notes (discovered during live validation against paloaltonetworks.com)

Four bugs the synthetic-fixture tests didn't catch — all surfaced during real-site validation against `paloaltonetworks.com` and fixed in this release:

- **Tags-bundle follow-fetch is the common case.** Enterprise sites have at.js *inside* the Tags JS bundle, not the inline HTML. Analyzer initially reported "no at.js detected" on real sites. Fixed by adding bundle URL detection + follow-fetch when no inline at.js markers are present.
- **Client-code regex was too loose.** Matched `cdn` from `cdn.tt.omtrdc.net` (legacy at.js CDN subdomain) instead of the real client code. Fixed by reordering priority: settings-dict → literal `clientCode:"..."` → subdomain `://CODE.tt.omtrdc.net` (with Adobe-infra subdomain blocklist).
- **Minified-bundle version detection.** The `at.js-X.Y.Z` filename regex only matches the script-src case. Tags-bundled sites have `version:"2.11.7"` inside the bundle far from the `at.js` token. Fixed with Reactor extension package marker detection (`adobe-target-v2/` → 2.x; `adobe-target/` no -v2 → 1.x) and version-literal extraction from the parsed extension settings.
- **Key-quoting regex mangled string contents.** The `objectLiteralToJson` converter's key-quoting regex matched `opacity:` inside `bodyHiddenStyle:"body {opacity: 0}"`, producing invalid JSON. Settings parser returned null on every minified bundle. Fixed with `transformOutsideStrings()` — a state-machine helper that applies regex transforms only outside string-literal contexts.

### What's NOT in this release (and where it lives)

- **Activity migration** — Adobe's official Target MCP covers this lane. The runbook output points to it explicitly when activity recreation is required (at.js 1.x clean-cutover).
- **Real-tenant integration test for `migrate_atjs_to_websdk` with `dryRun: false`** — deferred. The dry-run path is exercised by the test suite; the live-create path depends on Adobe credentials and live tenant state. Manual validation against the `agsinternal` sandbox is the next step.
- **JSDoc/JS migration consideration** — TypeScript remains. Trade-offs documented in the session HANDOVER.

### Migration notes

- **Fully backward-compatible.** No existing tool signatures or behavior changed. The 5 new tools are additive.
- **`setup_target_websdk` is unchanged.** The new migration tools compose on top of the existing orchestrator.
- **`tests/` was empty before v1.4** — there's no test-coverage regression to worry about; this release establishes the baseline.

---

## [1.3.1] - 2026-06-29

Hotfix closing out the long-standing v1.0 "duplicate Development environment" known issue. No new tools or features. **Tool count unchanged: 23.**

### Fixed

- **Deterministic environment selection on re-run.** When `setup_target_websdk` re-runs against a property that has duplicate environments for a single stage (a v1.0 artifact — see context below), the orchestrator now picks the **oldest** environment per stage (sorted ascending by `created_at`) instead of relying on Reactor's undefined list order. Same env ID is returned across every re-run; libraries pinned to the older env aren't silently swapped to a duplicate.
- **Duplicate-env warn log.** When `setupPropertyInfrastructure` detects more than one env per stage, it emits a stderr `warn` line listing the duplicate IDs and pointing the user at the manual cleanup path (Tags UI or `DELETE /environments/{id}`). Surfaces the polluted state instead of silently masking it.

### Context — why this didn't need a behavior change

Live re-validation against `agsinternal` on 2026-06-29 confirmed v1.1+ orchestrator code is already idempotent: re-running `setup_target_websdk` against a property with 3 canonical envs returns the same env IDs and creates nothing new. The duplicate state on the older `MCP-Validation-Luma-2026-06-22` test property was traced to commits prior to `c976d72` (`fix: make setup_target_websdk orchestrator fully idempotent`, 2026-06-22) where the env POST had no pre-flight check. The bug closed itself the day v1.1 shipped; the `troubleshooting.md` "tracked for v1.1.1" note was stale documentation.

This release upgrades the dedup from "last-write-wins on an undefined-order list" to "explicit oldest-first," which is the deterministic version of the behavior that was already happening accidentally. Pre-existing duplicate envs on legacy properties are NOT auto-deleted (deletion is risky when libraries may be attached) — the warn log gives the user the info needed to clean them up manually.

### Documentation

- `docs/troubleshooting.md` "Known issues" section rewritten: the duplicate-dev-env bug is now documented as **fixed in v1.1.0**, with manual cleanup steps for any legacy property still carrying duplicate envs.
- `HANDOVER.md` known-issues section updated accordingly.

---

## [1.3.0] - 2026-06-28

The "consultant-grade page-load rule" release. Closes 7 of the 9 gaps identified in the v1.2 consultant audit. The two PDP-specific items (Library Loaded + Guided Events on the ecommerce archetype's PDP rule, plus configurable PDP path) are deferred to v1.4. **Tool count: 22 → 23.**

### Added

- **`sync_property_catalog` tool** — upgrade a property created under an older MCP version (v1.0/v1.1/v1.2) to the current standard catalog. Idempotently adds the DEs and rules that are missing; touches nothing already present. Use this when a property is missing v1.1's `Page - Type` or `Target - Send Event Data` DEs because it was set up before those existed in the catalog.
- **Page-load rule conditions menu** — new `pageLoadConditions` orchestrator param accepts an array of typed condition specs. Compiled to the right Reactor descriptor + settings:
  - `url-matches` → `core::conditions::path-and-querystring`
  - `path-only` → `core::conditions::path`
  - `cookie-equals` → `core::conditions::cookie`
  - `domain-matches` → `core::conditions::domain`
  - `subdomain-matches` → `core::conditions::subdomain`
  - `data-element-equals` → `core::conditions::value-comparison`
  - `raw` → escape hatch for any Reactor descriptor + settings
  Each condition supports `negate`. All conditions are AND-ed on the rule. Confirmed live against core 3.4.4.
- **`dataElementSelection` selection map** on `setup_target_websdk` and `sync_property_catalog`. Categorical defaults (`pageContext`, `identity`, `targetProfile`, `xdm`, `environment`, `orderTracking`) plus per-name `overrides`. Lets consultants drop DE families their site doesn't need without writing rule code.
- **`includePageLoadRule: boolean`** orchestrator param (default `true`) — skip page-load rule creation entirely for sites managing the rule manually.

### Changed — Consultant-grade page-load rule

- **Trigger event: DOM Ready → Library Loaded (Page Top)**. Fires before DOM Ready so Target has a head start on personalization before pixels render. Significantly less flicker on personalized content.
- **Send Event: manual config → Guided Events mode**. The page-load rule now uses Adobe's "Use Guided Events" with the `personalizationRequest` mode — fetches Target decisions without double-counting a page view in Analytics. Wire `xdm` and `data` via DE references as before; Adobe derives the `type` field internally.
- **Data field wired to the `Target - Send Event Data` wrapper DE** by default. v1.1 created this DE but didn't reference it; v1.3 ensures the page-load rule's Send Event action actually passes profile attributes + mbox3rdPartyId to Target. Closes the "profile-based audience targeting silently fails" footgun.

### Fixed

- **Dot-notation in `Target - Profile Attributes` DE source code** — replaced bracket notation (`attrs["loyaltyStatus"]`) with dot notation (`attrs.loyaltyStatus`), eliminating the Reactor UI linter warnings. No functional change.

### Not in this release (deferred to v1.4)

- PDP rule (ecommerce archetype) Library Loaded + Guided Events conversion (item 4 in the audit) — defer
- Configurable PDP path with `discover_site` integration (item 5) — defer

These two are scoped together for v1.4 since they're PDP-specific.

### Migration notes

- **Backward compatible.** v1.2 callers using `includeOrderDes`, manual `flickerStyle`, etc. keep working unchanged. The new params have sensible defaults that match consultant best practice.
- **Re-running `setup_target_websdk` on a v1.2 property won't update the existing page-load rule** (idempotency-by-name correctly skips it). To get v1.3's Library Loaded + Guided Events rule on a v1.2 property: delete the old rule in the Reactor UI, then run `sync_property_catalog`. Or use `setup_target_websdk` on a fresh property name.

---

## [1.2.0] - 2026-06-27

### Added — Hosted HTTP deployment

This release adds **Streamable HTTP transport** so the same MCP can run as a hosted multi-tenant service. The original stdio mode is unchanged — every existing local install keeps working.

- **`src/index-http.ts`** — HTTP entry point. Boots a Streamable HTTP transport (per the November 2025 MCP spec). Each request is authenticated by custom headers and runs in an isolated AsyncLocalStorage context so multiple tenants can share one Node process without credential leakage.
- **`api/mcp.ts`** — Vercel serverless function wrapper.
- **`vercel.json`** — Vercel deployment config. Routes `/`, `/health`, `/mcp` to the same function with a 300-second timeout.
- **`src/request-context.ts`** — AsyncLocalStorage-backed per-request configuration. Includes `configFromHeaders()` for extracting tenant credentials from custom HTTP headers (`X-Adobe-Client-Id`, `X-Adobe-Client-Secret`, `X-Adobe-Org-Id`, `X-Adobe-Scopes`, `X-Adobe-Sandbox-Name`).
- **`docs/cx-coworker-setup.md`** — step-by-step guide for deploying to Vercel and connecting from Adobe CX Coworker.
- **`bin: target-websdk-foundation-http`** — new entry point for `npx target-websdk-foundation-http` to run a local HTTP dev server on port 3000.
- **`npm scripts`**: `dev:http`, `start:http`.

### Changed — Multi-tenant safety

The IMS token cache (`src/auth/adobe-ims.ts`) and Reactor company-ID cache (`src/api/reactor-client.ts`) were previously module-global singletons. In HTTP mode many tenants share one Node process, so these caches are now **keyed by `client_id` / `org_id`** to prevent cross-tenant leakage. Stdio mode behavior is unchanged (single tenant = single cache entry, same effective behavior as before).

`src/config.ts` is now context-aware: in HTTP mode, every `config.X` access reads from the current request's AsyncLocalStorage context; in stdio mode, the boot-time env parse continues to work unchanged. Existing API client code is unmodified (no parameter threading required).

### Documentation

- README updated with the dual-mode story (stdio vs HTTP) and a 1-click Deploy to Vercel button.
- CX Coworker setup guide covers prerequisites, one-time Vercel deploy, per-user connection flow, security notes, and self-hosting alternatives (Cloudflare Workers, Railway, Adobe internal infra).

### What's NOT in this release

The "principal-consultant grade" implementation improvements (Library Loaded event swap, Guided Events configuration, selectable DEs/rules, page-load rule conditions menu, fixing the linter warnings in custom-code DEs, ensuring `Target - Send Event Data` DE is created on legacy v1.0 properties) are scoped for **v1.3.0**. They're additive on top of the v1.2 transport work.

---

## [1.1.0] - 2026-06-22

### Added

- **`discover_site`** tool — static-fetch fingerprint of any website URL. Detects existing Tags/alloy/at.js/DTM/GTM implementations, data layer flavor (CEDDL / ACDL / GTM / Tealium / none), framework signals (Next / React / Vue / Angular / Svelte / Nuxt / Remix / Gatsby / vanilla), CMP vendor (OneTrust / Cookiebot / Adobe Consent / Iubenda / TrustArc / Didomi / Usercentrics / Quantcast / IAB TCF / none), and page-type heuristic. Returns a `recommended_setup` block ready to thread into `setup_target_websdk`. Static fetch only — no JS execution; SPA-aware discovery via Chrome MCP integration deferred to v1.2.
- **`apply_archetype`** tool — opinionated, vertical-specific composition. v1.1 ships only `ecommerce_standard`, which adds Product SKU/Name/Category DEs, Cart Item Count DE, XDM payloads for productViews/addToCart/checkouts, and 3 rules (PDP product-view on `/product/*` paths, Add to Cart on `ecommerce:addToCart` custom event, Checkout Start on `/checkout`). b2b_lead_gen / media_publisher / saas_funnel archetypes deferred to v1.2.
- **`Page - Type` data element** in the standard catalog — URL + DOM heuristic returning the most-targeted-against attribute in real Target audiences.
- **`Target - Send Event Data` wrapper data element** — returns the `{__adobe: {target: {profile, mbox3rdPartyId}}}` payload that Reactor requires as a `%DE name%` string reference. Without this, profile-based audience targeting silently fails to receive profile attributes.
- **`flickerSelectors: string[]`** orchestrator param — preferred prehiding scope. Composes a CSS rule scoped to specific containers rather than hiding the whole `<body>`.
- **`consentMode: "in" | "pending"`** orchestrator param — sets Web SDK `defaultConsent`. Use `"pending"` for EU/UK GDPR-compliant setups and wire your CMP to dispatch the consent grant.
- **4 new validate-time warns** in `validate_tags_property` — flags prehiding scope, consent mode, missing `Page - Type` DE, and missing `Target - Send Event Data` DE.
- **"Production-readiness checklist"** section in README — explicit list of items the MCP does NOT decide for you, with workarounds.

### Changed

- **`setup_target_websdk` orchestrator** is now fully idempotent across re-runs: detects existing datastreams by name, reuses existing hosts and per-stage environments, picks up existing Web SDK extension, dedupes DEs and rules by name, and reuses existing dev libraries (rebuilding rather than 409'ing on "environment already in use").
- **`createDevLibrary`** now reuses an existing library tied to the target environment, PATCHing the resource relationship to replace contents rather than POST-appending (idempotent rebuild).
- **`Send Event` rule action** now references `Target - Send Event Data` for its `data` field, so profile params and mbox3rdPartyId actually reach Target.

### Fixed

Bugs surfaced during live re-validation against the live Adobe Reactor API:

- **Field-name drift**: `resolveExtensionIds`, `installWebSdkExtension`, `getCoreExtensionId`, and the validator all checked `attributes.extension_package_name`, which is `undefined` on extension instances. Reactor populates the field as `attributes.name`. All call sites now check both fields for safety across API versions.
- **Stale validator check**: removed the `Target.settings.clientCode` critical-fail check. The modern Datastream API has no `clientCode` field; Target tenant is org-level.
- **Revision filter missing**: `resolveCoreAndAlloy` (used by archetypes) didn't filter to `revision_number=0`, allowing `find()` to return a stale revision whose pinned package version didn't expose required descriptors. Now filters to HEAD revisions.
- **Wrong descriptor name**: `core::conditions::path-and-query` does not exist on the current core extension package. The correct descriptor is `core::conditions::path-and-querystring` (with "string"). Affected the order-confirmation rule (latent until `includeOrderRule: true`) and the ecommerce archetype's PDP + checkout rules.
- **Wrong field name on custom-event descriptor**: the `core::events::custom-event` schema uses `type` (the event name), not `eventType`. Affected the ecommerce archetype's Add to Cart rule.

### Known issues

- **Duplicate development environment** on re-run of `setup_target_websdk` against an existing property. Cosmetic; tracked for v1.1.1 patch. See [docs/troubleshooting.md](docs/troubleshooting.md#v110--duplicate-development-environment-on-re-run-of-setup_target_websdk).

### Tooling

- Tool count: 20 → **22** across 5 → **7** tool groups.
- Banner reads: `Target Web SDK Foundation v1.1.0 · 22 tools registered across 7 tool groups`.

---

## [1.0.0] - 2026-06-13

### Added

- Initial release: 20 MCP tools that bootstrap a complete Adobe Target Web SDK implementation end-to-end — datastream, Tags property, Web SDK extension, data elements, page-load rule, dev library, embed code.
- Validated against the live Adobe Edge Network during development.
- Targets Adobe's Reactor API (`https://reactor.adobe.io`) and the undocumented Edge Metadata API (`https://edge.adobe.io/metadata/...`) used by Adobe's own Data Collection UI.
- Comprehensive Adobe Developer Console + Admin Console setup guide.
- 12 schema corrections vs. internal-spec assumptions, captured during initial development:
  - Web SDK extension package name `adobe-alloy` (not `com.adobe.alloy`)
  - Settings shape `{instances: [{name, edgeConfigId, ...}]}` (not flat top-level fields)
  - Delegate descriptors with `adobe-alloy::` prefix (not `com.adobe.alloy::`)
  - Identity-map descriptor uses `identity-map` (kebab-case)
  - `set-variable` renamed to `update-variable`
  - Custom-code DE schema rejects `language` field
  - Identity-map settings have NO `cacheLifetime` / `storageDuration` wrapper
  - Rule components POST to `/properties/{id}/rule_components` (not `/rules/{id}/rule_components`)
  - Send Event needs `instanceName: "alloy"` and `xdm` must be a `%DE name%` string ref
  - Library uses revision model (PATCH-revise heads, attach via per-type relationship endpoints)
  - Datastream API is at `edge.adobe.io/metadata/...` with `x-api-key: Activation-DTM` (not `platform.adobe.io/data/core/edge/datastreams`)
  - Embed URL formed as `https://assets.adobedtm.com/{library_path}/{library_entry_points[0].library_name}`
