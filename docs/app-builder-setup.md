# Adobe App Builder deployment

`target-websdk-foundation` can be hosted on Adobe App Builder (Adobe I/O Runtime) as an alternative to Vercel. The two deploys are independent — they share the same business logic via `build/index-http.js` and neither replaces the other.

This guide covers the App Builder deploy. For the Vercel path, see [`cx-coworker-setup.md`](cx-coworker-setup.md).

---

## When to pick App Builder vs Vercel

| Factor | Vercel (canonical) | App Builder |
|---|---|---|
| **Setup time** | 5 min | 30 min (one-time), 3 min per redeploy |
| **URL shape** | `<slug>.vercel.app/mcp` | `adobeioruntime.net/api/v1/web/{namespace}/{package}/mcp` |
| **Auto-deploy on git push** | ✅ Configured | ⚠️ Not by default — set up via `aio app ci` or manual `aio app deploy` per merge |
| **Function timeout ceiling** | 300s (free tier) | 60s standard / 300s Enterprise |
| **Streaming HTTP** | ✅ Native | ⚠️ Degrades to request/response — standard MCP tool calls work; server-initiated streaming does not |
| **Cost** | Free tier fits solo usage | Consumes I/O Runtime quota (usually plentiful for MCP scale) |
| **Adobe-internal listing** | Not eligible | Path to `cx-enterprise.adobe.io` and CX Enterprise badge in CX Coworker |
| **Consolidation appeal** | External | "Adobe things on Adobe infra" |

**Default recommendation:** Vercel for individual / small-team use. App Builder when you need the Adobe-internal listing or corporate policy blocks Vercel.

---

## One-time setup

### 1. Install the Adobe I/O CLI

```powershell
npm install -g @adobe/aio-cli
aio --version   # verify — should show @adobe/aio-cli/<major>
```

### 2. Authenticate

```powershell
aio login
```

Opens a browser for Adobe OAuth. Credentials go to Windows Credential Manager (Windows) / Keychain (macOS). No token typing.

### 3. Set up a workspace via Adobe Developer Console

If you don't already have one:

1. Open https://developer.adobe.com/console
2. **Create new project → From template → App Builder** (or use an existing project like the `WebSDK MCP` project)
3. Ensure your project has at least one workspace (e.g. `Production` + `Stage`)
4. In each workspace, click **Add service → Adobe I/O Runtime**
   - Without this, `aio app deploy` fails with a "no runtime namespace" error
5. Download the workspace config JSON (Workspaces → Download all) — you'll import it locally next

### 4. Link the local repo to your workspace

From the repo root:

```powershell
cd "C:\Users\ohlan\Downloads\AI Learning\target-websdk-foundation"
aio app use path/to/downloaded-workspace-config.json
```

This creates:
- `.aio` — workspace + namespace binding (safe to commit? See §Security below)
- `.env` — runtime secrets (**never commit**, already in `.gitignore`)

Verify:
```powershell
aio where     # shows current org + project + workspace
aio runtime namespace list   # confirms the runtime is provisioned
```

---

## Deploy

### First deploy

```powershell
npm ci
npm run build            # produces build/index-http.js that the action imports
aio app deploy
```

`aio app deploy` bundles the action, uploads it to Adobe I/O Runtime, and prints the deployed URL. Expected output:

```
Deploying actions ...
Building action target-websdk-foundation/mcp
Deployed action target-websdk-foundation/mcp

Web actions:
  -> https://adobeioruntime.net/api/v1/web/{yourNamespace}/target-websdk-foundation/mcp
```

### Redeploy after code changes

Same commands. `aio app deploy` is idempotent — it replaces the existing action.

### Redeploy after workspace change

```powershell
aio app use path/to/new-workspace-config.json --overwrite
aio app deploy
```

---

## Verify the deploy

```powershell
$url = "https://adobeioruntime.net/api/v1/web/{yourNamespace}/target-websdk-foundation/mcp"
$ProgressPreference = 'SilentlyContinue'
Invoke-RestMethod -Uri "$url/health" -TimeoutSec 15
```

Expected:

```json
{
  "name": "target-websdk-foundation",
  "version": "1.6.0",
  "transport": "streamable-http",
  "tools_count": 28,
  "docs": "https://github.com/Vikas-O7/target-websdk-foundation",
  "required_headers": [...]
}
```

If the tools_count matches the version in `main`, you're live.

---

## Connect from CX Coworker

Exactly the same headers as the Vercel deploy — only the URL changes.

| Field | Value |
|---|---|
| **Server Name** | `target-websdk-foundation (app-builder)` |
| **Source URL** | `https://adobeioruntime.net/api/v1/web/{yourNamespace}/target-websdk-foundation/mcp` |
| **Connection Type** | HTTP |
| **Tool Timeout (seconds)** | 60 (I/O Runtime standard) or 300 (Enterprise) — cap to your action's `timeout` |
| **Authentication** | None (custom via headers) |
| Headers | The five `X-Adobe-*` values documented in [cx-coworker-setup.md](cx-coworker-setup.md) |

---

## Limitations of the App Builder deploy

1. **No server-initiated streaming.** Adobe I/O Runtime actions return a single response — the MCP Streamable HTTP transport degrades to request/response. Standard `tools/list` and `tools/call` requests work fine (they're single-message by design). Long-running tools with progress notifications don't stream — you get a single final response. Use Vercel if you need streaming.
2. **60s timeout on standard tier.** `create_dev_library` builds can take 30-60s and occasionally exceed this. If the action times out on library builds, either upgrade to Enterprise (300s) or retry.
3. **Cold-start latency.** Similar to Vercel serverless (~500ms). After the first invocation in a session, subsequent calls are warm.
4. **No auto-deploy on git push (out of the box).** Set up a GitHub Action that runs `aio app deploy` on merge to `main` if you want parity with the Vercel workflow — see [aio-app-plugin-github-actions](https://github.com/adobe/aio-app-plugin-github-actions) for scaffolding.

---

## Security notes

- **`.env` is gitignored.** Never commit — App Builder env vars live here.
- **`.aio` contains workspace bindings** (project ID + workspace ID + namespace). Not strictly secret, but tenant-identifying — treat as private. Add to `.gitignore` if you're publishing the repo publicly (it's not in the default `.gitignore`; add it if needed).
- **The MCP handles tenant credentials per-request via `X-Adobe-*` headers.** The action itself has no persistent Adobe credentials — `require-adobe-auth: false` on the action tells I/O Runtime to accept anonymous POSTs, and the tenant creds arrive with each MCP request.
- **Rotate any secrets** you accidentally deployed via `aio app deploy` — I/O Runtime stores action params (including secrets) in Adobe's control plane. Redeploying with new values clears the old ones.

---

## Troubleshooting

### `aio app deploy` fails with "no runtime namespace"
The workspace doesn't have Adobe I/O Runtime service added. In Developer Console, open the workspace → Add service → Adobe I/O Runtime → Save. Then re-download the workspace config and `aio app use` it.

### Action deployed but `/health` returns 404
Path routing issue. The action deploys at `.../target-websdk-foundation/mcp` — the `/health` path is a sub-route handled inside `handleHttpRequest`. Confirm you're appending `/health` to the full action URL, not replacing `/mcp` with `/health`.

### `Cannot find module '../../build/index-http.js'`
You need to `npm run build` before `aio app deploy`. The action imports the compiled output, not the TypeScript sources. Add a pre-deploy hook if you're deploying via CI.

### 60s timeout on library builds
Your workspace is on I/O Runtime standard tier. Either request Enterprise (300s max) via Adobe's internal process, or retry `create_dev_library` a couple of times — library builds typically take 20-40s but spike occasionally.

### CX Coworker shows "connected" but tools 404
Cached tool list. Remove + re-add the MCP server in CX Coworker to force a fresh probe.

### Different tools_count on App Builder vs Vercel deploys
You deployed different commits. Either `git pull` + `aio app deploy` again, or check that both deploys pulled from the same `main` HEAD.

---

## Cost + quota

The MCP is stateless + small — expected footprint:

| Resource | Per invocation | Monthly (100 users, 50 tool calls each) |
|---|---|---|
| Compute | ~500ms | ~2500s = 0.7 hours |
| Memory | 512MB | 0.35 GB·h |
| Bandwidth | ~10KB | ~50MB |

Well within Adobe I/O Runtime free / standard quotas for most teams. Enterprise tier only needed for the 300s timeout ceiling (library builds).
