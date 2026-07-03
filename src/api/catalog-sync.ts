/**
 * Catalog sync — bring an existing Tags property up to the current standard
 * catalog without re-running the full orchestrator.
 *
 * v1.6 update: added `resourceUpdateMode: "skip" | "update"` to fix the
 * class of problem where a property was set up with earlier-version
 * templates (wrong data-layer flavor, wrong guided-event value) and the
 * consultant can't get the fixed templates onto the property without
 * either abandoning the property or hand-deleting resources.
 *
 *   • "skip" (default, backward-compatible) — existing DEs / rules are
 *     left untouched by name. Only missing items get created. Matches
 *     v1.3 behavior. Safe on every property, ever.
 *   • "update" — existing DEs get PATCHed to the current template
 *     settings (resource ID preserved so any library references stay
 *     valid — the next build picks up the new head revision). The
 *     page-load rule is DELETED and re-CREATED (rule_component-level
 *     updates require more moving parts than the MVP warrants).
 *
 * Limits (honest):
 *   - "recreate" mode (delete-and-recreate DEs) is not in v1.6 — DELETE
 *     on a DE currently referenced by a published library revision has
 *     tenant-specific semantics we haven't tested. PATCH is safer.
 *   - Rule component-level updates aren't implemented — the whole rule
 *     is dropped and rebuilt. If you had custom conditions or actions
 *     on the standard page-load rule, they will be lost on "update".
 *     Same-shape re-creation is fine; anything you customized in the
 *     Reactor UI, save first.
 *   - Doesn't touch the Web SDK extension settings. Use
 *     `install_websdk_extension` for those.
 */

import {
  reactorPaginate,
  reactorRequest,
  ensureSettingsString,
  type JsonApiResource,
  type JsonApiSingleResponse,
} from "./reactor-client.js";
import {
  createStandardDataElements,
  createStandardRules,
} from "./setup.js";
import {
  standardDataElements,
  type DataElementSelection,
  type DataLayerFlavor,
  type PageLoadCondition,
} from "./templates.js";
import { log } from "../log.js";

// Local copies of category names — keep in sync with templates.ts
// DECategory if it grows.
const ALL_CATEGORIES = [
  "pageContext",
  "identity",
  "targetProfile",
  "xdm",
  "environment",
  "orderTracking",
] as const;

export type ResourceUpdateMode = "skip" | "update";

export interface SyncCatalogInput {
  propertyId: string;
  /**
   * Data-layer paths threaded through when creating NEW DEs and, when
   * resourceUpdateMode:"update", also used to regenerate settings on
   * existing DEs.
   */
  pageNamePath?: string;
  crmIdPath?: string;
  orderIdPath?: string;
  orderTotalPath?: string;
  /** v1.5 — data-layer flavor. Same semantics as `setup_target_websdk`. */
  dataLayerFlavor?: DataLayerFlavor;
  /** v1.5 — event name for GTM flavor. Default "pageView". */
  gtmEventName?: string;
  /**
   * v1.6 — how to handle DEs / rules that already exist on the property.
   *
   *   • "skip" (default) — backward-compatible. Only add missing items.
   *   • "update" — PATCH existing DEs to current template settings;
   *     DELETE + recreate the page-load rule if it exists.
   *
   * Use "update" when a previous setup used stale templates (e.g. wrong
   * data-layer flavor, pre-v1.5 guided-event value) and you want the
   * current version's templates applied without recreating the property.
   */
  resourceUpdateMode?: ResourceUpdateMode;
  /**
   * Selection passed through to createStandardDataElements / Rules.
   * Default: enable all DE categories except orderTracking; include
   * the page-load rule.
   */
  dataElementSelection?: DataElementSelection;
  /** v1.3 — gate page-load rule on conditions if added. */
  pageLoadConditions?: PageLoadCondition[];
  /** v1.3 — opt out of page-load rule creation. Default true. */
  includePageLoadRule?: boolean;
  /** Include order-confirmation rule. Default false. */
  includeOrderRule?: boolean;
  /** Don't try to rebuild the dev library after sync. Default true. */
  rebuildDevLibraryAfter?: boolean;
}

export interface SyncCatalogResult {
  property_id: string;
  before: {
    data_element_count: number;
    rule_count: number;
  };
  data_elements: {
    added: Array<{ name: string; id: string }>;
    updated: Array<{ name: string; id: string }>;
    skipped_existing: Array<{ name: string; id: string }>;
  };
  rules: {
    added: Array<{ name: string; ruleId: string; components: number }>;
    updated: Array<{ name: string; ruleId: string; components: number }>;
    skipped_existing: Array<{ name: string; reason: string }>;
  };
  next_steps: string[];
}

// ── Resolve extension IDs we need before calling create_standard_* ──
async function resolveExtIds(
  propertyId: string
): Promise<{ alloyExtId: string; coreExtId: string }> {
  const exts = await reactorPaginate<{
    name?: string;
    extension_package_name?: string;
  }>(`/properties/${propertyId}/extensions`, {
    params: { "filter[revision_number]": "EQ 0" },
  });
  const match = (target: string) =>
    exts.find((e) => {
      const a = e.attributes;
      return a.name === target || a.extension_package_name === target;
    });
  const alloy = match("adobe-alloy");
  const core = match("core");
  if (!alloy || !core) {
    throw new Error(
      `sync_property_catalog: required extensions missing on property ${propertyId} (core=${!!core}, alloy=${!!alloy}). The property must have the Web SDK installed before catalog sync. Run setup_target_websdk or install_websdk_extension first.`
    );
  }
  return { alloyExtId: alloy.id, coreExtId: core.id };
}

// ── PATCH an existing data element's settings in place ─────
/**
 * PATCHes the head revision (revision_number:0) of a data element with
 * new settings. Preserves the resource ID, so any library that has the
 * OLD head's revision still works — the next library build will mint a
 * new stable revision from the updated head.
 */
async function updateDataElementSettings(
  deId: string,
  newSettings: string
): Promise<void> {
  await reactorRequest(`/data_elements/${deId}`, {
    method: "PATCH",
    body: {
      data: {
        id: deId,
        type: "data_elements",
        attributes: { settings: ensureSettingsString(newSettings) },
      },
    },
  });
}

// ── DELETE a rule (used only in update mode for the page-load rule) ─
async function deleteRule(ruleId: string): Promise<void> {
  await reactorRequest(`/rules/${ruleId}`, { method: "DELETE" });
}

// ── Public ──────────────────────────────────────────────────
export async function syncPropertyCatalog(
  input: SyncCatalogInput
): Promise<SyncCatalogResult> {
  const updateMode: ResourceUpdateMode = input.resourceUpdateMode ?? "skip";

  // Snapshot baseline: existing DEs (by name) + rules (by name)
  const [existingDes, existingRules] = await Promise.all([
    reactorPaginate<{ name?: string }>(
      `/properties/${input.propertyId}/data_elements`,
      { params: { "filter[revision_number]": "EQ 0" } }
    ),
    reactorPaginate<{ name?: string }>(
      `/properties/${input.propertyId}/rules`,
      { params: { "filter[revision_number]": "EQ 0" } }
    ),
  ]);
  const existingDeIdsByName = new Map<string, string>(
    existingDes.map((d) => [
      (d.attributes as { name?: string }).name ?? "",
      d.id,
    ])
  );
  const existingRuleIdsByName = new Map<string, string>(
    existingRules.map((r) => [
      (r.attributes as { name?: string }).name ?? "",
      r.id,
    ])
  );
  const before = {
    data_element_count: existingDes.length,
    rule_count: existingRules.length,
  };

  const { alloyExtId, coreExtId } = await resolveExtIds(input.propertyId);

  // ── 1. Update phase (only runs when resourceUpdateMode:"update") ──
  //
  // We regenerate the standard catalog with the caller's current
  // flavor + paths, then walk it: any DE that exists on the property
  // by name gets its settings PATCHed to match. New DEs fall through
  // to the create phase below.
  const updatedDes: Array<{ name: string; id: string }> = [];
  const updatedRules: Array<{
    name: string;
    ruleId: string;
    components: number;
  }> = [];

  if (updateMode === "update") {
    const targetCatalog = standardDataElements({
      pageNamePath:
        input.pageNamePath ?? "digitalData.page.pageInfo.pageName",
      crmIdPath:
        input.crmIdPath ??
        "digitalData.user[0].profile[0].profileInfo.profileID",
      orderIdPath: input.orderIdPath,
      orderTotalPath: input.orderTotalPath,
      dataLayerFlavor: input.dataLayerFlavor,
      gtmEventName: input.gtmEventName,
      selection: input.dataElementSelection ?? {
        pageContext: true,
        identity: true,
        targetProfile: true,
        xdm: true,
        environment: true,
        orderTracking: false,
      },
    });

    for (const targetDe of targetCatalog) {
      const existingId = existingDeIdsByName.get(targetDe.name);
      if (!existingId) continue; // will be created by the phase-2 create call
      try {
        await updateDataElementSettings(existingId, targetDe.settings);
        updatedDes.push({ name: targetDe.name, id: existingId });
      } catch (err) {
        log.warn(
          `sync_property_catalog: PATCH failed for DE "${targetDe.name}" (${existingId}) — leaving existing settings. Error: ${(err as Error).message}`
        );
      }
    }

    // Page-load rule refresh — DELETE existing (if present), then let
    // the phase-2 create call recreate it with the current template.
    if (input.includePageLoadRule !== false) {
      const pageLoadRuleName = "All Pages - Target WebSDK - Page Load";
      const existingRuleId = existingRuleIdsByName.get(pageLoadRuleName);
      if (existingRuleId) {
        try {
          await deleteRule(existingRuleId);
          existingRuleIdsByName.delete(pageLoadRuleName);
          log.info(
            `sync_property_catalog: deleted stale page-load rule (${existingRuleId}) — will recreate with current templates`
          );
        } catch (err) {
          log.warn(
            `sync_property_catalog: DELETE failed for page-load rule (${existingRuleId}). Rule will be treated as skipped-existing. Error: ${(err as Error).message}`
          );
        }
      }
    }
  }

  // ── 2. Create phase — same as pre-v1.6, backfills missing items ──
  const desRes = await createStandardDataElements({
    propertyId: input.propertyId,
    alloyExtensionId: alloyExtId,
    coreExtensionId: coreExtId,
    pageNameDataLayerPath:
      input.pageNamePath ?? "digitalData.page.pageInfo.pageName",
    crmIdDataLayerPath:
      input.crmIdPath ??
      "digitalData.user[0].profile[0].profileInfo.profileID",
    orderIdPath: input.orderIdPath,
    orderTotalPath: input.orderTotalPath,
    dataLayerFlavor: input.dataLayerFlavor,
    gtmEventName: input.gtmEventName,
    selection: input.dataElementSelection ?? {
      pageContext: true,
      identity: true,
      targetProfile: true,
      xdm: true,
      environment: true,
      orderTracking: false,
    },
  });

  const addedDes: Array<{ name: string; id: string }> = [];
  const skippedExistingDes: Array<{ name: string; id: string }> = [];
  const updatedNamesSet = new Set(updatedDes.map((u) => u.name));
  for (const item of desRes.created) {
    if (updatedNamesSet.has(item.name)) continue; // already accounted for
    if (existingDeIdsByName.has(item.name)) {
      skippedExistingDes.push({ name: item.name, id: item.id });
    } else {
      addedDes.push({ name: item.name, id: item.id });
    }
  }

  const rulesRes = await createStandardRules({
    propertyId: input.propertyId,
    alloyExtensionId: alloyExtId,
    coreExtensionId: coreExtId,
    includePageLoadRule: input.includePageLoadRule ?? true,
    pageLoadConditions: input.pageLoadConditions,
    includeOrderRule: input.includeOrderRule ?? false,
  });

  // Reclassify: rules that were deleted+recreated in this call get
  // reported as `updated` rather than `added`.
  const addedRules: Array<{
    name: string;
    ruleId: string;
    components: number;
  }> = [];
  for (const r of rulesRes.created) {
    // If we deleted a rule earlier this call, we won't find it in the
    // pre-call existing map (we cleared the entry). Treat any rule
    // named "All Pages - Target WebSDK - Page Load" as an update in
    // update mode, since we know we deleted it.
    if (
      updateMode === "update" &&
      r.name === "All Pages - Target WebSDK - Page Load"
    ) {
      updatedRules.push(r);
    } else {
      addedRules.push(r);
    }
  }

  // ── 3. Next-steps text ──
  const totalChanges =
    addedDes.length +
    updatedDes.length +
    addedRules.length +
    updatedRules.length;
  const next_steps: string[] = [];
  if (totalChanges === 0) {
    next_steps.push(
      "Property is already in sync with the current catalog. No changes made."
    );
  } else {
    const bits: string[] = [];
    if (addedDes.length) bits.push(`${addedDes.length} DE(s) added`);
    if (updatedDes.length) bits.push(`${updatedDes.length} DE(s) updated`);
    if (addedRules.length) bits.push(`${addedRules.length} rule(s) added`);
    if (updatedRules.length)
      bits.push(`${updatedRules.length} rule(s) updated`);
    next_steps.push(bits.join(", ") + ".");
    next_steps.push(
      "Run create_dev_library next so the updated resources are included in the next build."
    );
    next_steps.push(
      "Run validate_tags_property afterward to confirm the current baseline is in place."
    );
    if (updatedDes.length || updatedRules.length) {
      next_steps.push(
        "Note: PATCHed DEs preserved their resource IDs (library refs stay valid until next build). The page-load rule was recreated with a new ID — any library that referenced the old rule ID must be rebuilt via create_dev_library."
      );
    }
  }
  void ALL_CATEGORIES;

  return {
    property_id: input.propertyId,
    before,
    data_elements: {
      added: addedDes,
      updated: updatedDes,
      skipped_existing: skippedExistingDes,
    },
    rules: {
      added: addedRules,
      updated: updatedRules,
      skipped_existing: rulesRes.skipped,
    },
    next_steps,
  };
}

// Re-exported for external consumers (v1.6+).
export type { JsonApiResource, JsonApiSingleResponse };
