import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { setupTargetWebsdk } from "../api/orchestration.js";

function ok(text: string) {
  return { content: [{ type: "text" as const, text }] };
}
function fail(error: unknown) {
  return {
    content: [
      { type: "text" as const, text: `Error: ${(error as Error).message}` },
    ],
    isError: true,
  };
}

export function registerOrchestrationTools(server: McpServer) {
  // ── setup_target_websdk ─────────────────────────────────
  server.tool(
    "setup_target_websdk",
    "Full end-to-end setup wizard for a Target Web SDK implementation. Creates the datastream, adds Target (and optionally Analytics for A4T), creates a Tags property + host + all three environments, installs the Web SDK extension, creates all standard data elements + rules, builds the dev library, optionally runs full validation, and returns the dev embed code. Idempotent — re-running the same input picks up existing resources where possible. On failure at any step, partial progress is returned so you can fix the underlying cause and resume.",
    {
      // Datastream
      datastreamName: z.string().min(1),
      targetClientCode: z
        .string()
        .min(1)
        .describe(
          "Adobe Target client code, e.g. 'agsinternal'. Same value as ADOBE_TARGET_CLIENT_CODE."
        ),
      targetPropertyToken: z
        .string()
        .optional()
        .describe(
          "Optional at_property token for workspace isolation."
        ),
      includeA4t: z.boolean().default(false),
      reportSuites: z.array(z.string()).optional(),
      trackingServer: z.string().optional(),

      // Property
      propertyName: z.string().min(1),
      domains: z.array(z.string().min(1)).min(1),

      // Web SDK
      flickerStyle: z
        .string()
        .default("body { opacity: 0 !important }")
        .describe(
          "Raw CSS rule to prehide while Target loads. Default hides whole body (legacy v1.0 behavior). Prefer flickerSelectors for scoped prehiding — the senior-consultant best practice."
        ),
      flickerSelectors: z
        .array(z.string().min(1))
        .optional()
        .describe(
          "v1.1 — preferred prehiding scope. CSS selectors to hide while Target loads (e.g. ['#hero', '.product-card', '.checkout-cta']). When set, takes precedence over flickerStyle. Scopes prehiding to just these containers, avoiding the whole-body blank-page failure mode."
        ),
      consentMode: z
        .enum(["in", "pending"])
        .default("in")
        .describe(
          "v1.1 — Web SDK consent default. 'in' = SDK fires Target calls immediately (default, US-safe). 'pending' = SDK waits for explicit consent grant via a Set Consent action; required for EU/UK GDPR compliance. When 'pending', wire your CMP (OneTrust / Cookiebot / Adobe Consent / etc.) to dispatch the consent grant — see docs/consent-management.md."
        ),

      // Data elements
      pageNamePath: z
        .string()
        .default("digitalData.page.pageInfo.pageName")
        .describe("Path to the page name. Semantics depend on dataLayerFlavor: CEDDL/ACDL/custom expect a dot-notation lookup; GTM expects a path INSIDE a pushed event object (e.g. \"page.name\"). Default assumes CEDDL — override for GTM/ACDL sites."),
      crmIdPath: z
        .string()
        .default("digitalData.user[0].profile[0].profileInfo.profileID")
        .describe("Path to CRM ID. Same flavor-dependent semantics as pageNamePath."),
      dataLayerFlavor: z
        .enum(["ceddl", "acdl", "gtm", "custom"])
        .default("ceddl")
        .describe(
          "v1.5 — Data-layer flavor of the target site. 'ceddl' (default): flat digitalData JS Variable DE. 'gtm': push-based dataLayer[] traversal via custom-code DE — pageNamePath and crmIdPath are treated as sub-paths inside the matching pushed event. 'acdl': Adobe Client Data Layer via getState(). 'custom': paths treated as JS expressions. Live-diagnose the site's actual flavor first — wrong choice fails silently (DEs return defaults, audience targeting misses)."
        ),
      gtmEventName: z
        .string()
        .default("pageView")
        .describe(
          "v1.5 — When dataLayerFlavor:'gtm', the DE walks dataLayer[] newest-first looking for entries with this `event` property. Change to your site's page-view event name (common: 'pageView', 'page_view', 'gtm.load')."
        ),
      includeOrderDes: z.boolean().default(false),
      dataElementSelection: z
        .object({
          pageContext: z.boolean().optional().describe("DEs: Page-Name, URL, Referrer, Type. Default true."),
          identity: z.boolean().optional().describe("DEs: User-AuthState, User-CRMID, XDM-IdentityMap. Default true."),
          targetProfile: z.boolean().optional().describe("DEs: Target-ProfileAttributes, Target-mbox3rdPartyId, Target-SendEventData. Default true. Disabling breaks profile-based audience targeting."),
          xdm: z.boolean().optional().describe("DE: XDM-PageView. Default true. Disabling breaks Send Event."),
          environment: z.boolean().optional().describe("DE: Environment-Name. Default true."),
          orderTracking: z.boolean().optional().describe("DEs: Order-ID, Order-Total, Order-Products. Default false (opt-in for ecommerce)."),
          overrides: z
            .record(z.string(), z.boolean())
            .optional()
            .describe("Per-DE-name force-include or force-exclude. Wins over category defaults. Example: { 'Page - Referrer': false } drops just the referrer DE."),
        })
        .optional()
        .describe(
          "v1.3 — categorical DE selection plus per-name overrides. Default: all categories on EXCEPT orderTracking. Senior consultants use this to drop DE families their site doesn't need."
        ),

      // Rules
      renderDecisions: z.boolean().default(true),
      includePageLoadRule: z
        .boolean()
        .default(true)
        .describe("v1.3 — set false to skip creating the page-load rule entirely (rare; only if managing the page-load rule manually)."),
      pageLoadConditions: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("url-matches"),
              paths: z.array(z.object({ value: z.string().min(1), isRegex: z.boolean().optional() })).min(1),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("path-only"),
              paths: z.array(z.object({ value: z.string().min(1), isRegex: z.boolean().optional() })).min(1),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("cookie-equals"),
              name: z.string().min(1),
              values: z.array(z.object({ value: z.string().min(1), isRegex: z.boolean().optional() })).min(1),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("domain-matches"),
              domains: z.array(z.string().min(1)).min(1),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("subdomain-matches"),
              subdomains: z.array(z.string().min(1)).min(1),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("data-element-equals"),
              dataElementName: z.string().min(1),
              expectedValue: z.string(),
              caseInsensitive: z.boolean().optional(),
              negate: z.boolean().optional(),
            }),
            z.object({
              kind: z.literal("raw"),
              delegateDescriptorId: z.string().min(1),
              settings: z.record(z.string(), z.unknown()),
              name: z.string().optional(),
              negate: z.boolean().optional(),
            }),
          ])
        )
        .optional()
        .describe(
          "v1.3 — conditions menu for the page-load rule. Common kinds: url-matches / path-only / cookie-equals / domain-matches / subdomain-matches / data-element-equals. Use 'raw' as escape hatch for any Reactor descriptor. All conditions are AND-ed. Omit for 'fire on every page' (v1.2 default)."
        ),
      includeOrderRule: z.boolean().default(false),
      orderPagePath: z.string().default("/order-confirmation"),

      // Library
      libraryName: z.string().optional(),

      // Validation
      runValidation: z.boolean().default(true),
    },
    async (input) => {
      try {
        const result = await setupTargetWebsdk(input);
        return ok(JSON.stringify(result, null, 2));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
