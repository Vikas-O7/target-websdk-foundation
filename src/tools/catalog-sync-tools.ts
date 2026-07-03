import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { syncPropertyCatalog } from "../api/catalog-sync.js";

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

export function registerCatalogSyncTools(server: McpServer) {
  server.tool(
    "sync_property_catalog",
    "Bring an existing Tags property up to the current standard catalog without re-running full setup. Two modes via `resourceUpdateMode`: 'skip' (default, backward-compatible) only adds missing DEs/rules and leaves existing ones untouched; 'update' additionally PATCHes existing DEs' settings to the current template (resource IDs preserved so library refs stay valid) and DELETE+re-CREATEs the page-load rule (needed when the previous setup used stale templates like the pre-v1.5 wrong `guidedEvent` value or a CEDDL path on a GTM-flavor site). Use 'update' when a property was set up with an earlier MCP version and you want to fix it in place without abandoning the property. After running, call create_dev_library so the changes are included in the next build.",
    {
      propertyId: z.string().min(1),
      resourceUpdateMode: z
        .enum(["skip", "update"])
        .default("skip")
        .describe(
          "v1.6 — 'skip' (default) leaves existing DEs/rules untouched, only adds missing ones. 'update' PATCHes existing DEs' settings to match current templates AND deletes+recreates the page-load rule. Use 'update' to retrofit fixes onto a property that was set up with earlier-version templates (wrong dataLayerFlavor, pre-v1.5 guidedEvent value, etc.)."
        ),
      pageNamePath: z
        .string()
        .default("digitalData.page.pageInfo.pageName")
        .describe(
          "Page name path. In 'skip' mode: used only for newly-added Page - Name DE. In 'update' mode: applied to the existing Page - Name DE too. Semantics depend on dataLayerFlavor (see setup_target_websdk for details)."
        ),
      crmIdPath: z
        .string()
        .default("digitalData.user[0].profile[0].profileInfo.profileID")
        .describe(
          "CRM ID path. Same semantics as pageNamePath — used for newly-added or (in update mode) existing User - CRM ID DE."
        ),
      dataLayerFlavor: z
        .enum(["ceddl", "acdl", "gtm", "custom"])
        .optional()
        .describe(
          "v1.5 — data-layer flavor. Determines DE source-code shape for Page - Name and User - CRM ID. Default 'ceddl' preserves pre-v1.5 behavior. Use 'gtm' for push-based dataLayer sites."
        ),
      gtmEventName: z
        .string()
        .optional()
        .describe(
          "v1.5 — GTM event name filter when dataLayerFlavor:'gtm'. Default 'pageView'."
        ),
      orderIdPath: z
        .string()
        .optional()
        .describe("Used only when adding the orderTracking DEs. Default: digitalData.transaction.transactionID."),
      orderTotalPath: z
        .string()
        .optional()
        .describe("Used only when adding the orderTracking DEs. Default: digitalData.transaction.total.basePrice."),
      dataElementSelection: z
        .object({
          pageContext: z.boolean().optional(),
          identity: z.boolean().optional(),
          targetProfile: z.boolean().optional(),
          xdm: z.boolean().optional(),
          environment: z.boolean().optional(),
          orderTracking: z.boolean().optional(),
          overrides: z.record(z.string(), z.boolean()).optional(),
        })
        .optional()
        .describe(
          "Catalog selection. Default for sync: all categories ON (add everything missing). Override to limit scope, e.g. { orderTracking: false } to skip order DEs."
        ),
      includePageLoadRule: z.boolean().default(true),
      includeOrderRule: z.boolean().default(false),
    },
    async (input) => {
      try {
        const result = await syncPropertyCatalog(input);
        return ok(JSON.stringify(result, null, 2));
      } catch (e) {
        return fail(e);
      }
    }
  );
}
