/**
 * Tests for v1.5 data-layer flavor support + fixed guided event schema.
 *
 * Covers:
 *   • standardDataElements branches on dataLayerFlavor for Page-Name + User-CRM-ID
 *   • deGtmDataLayerLookup + deAcdlLookup produce valid, executable JS
 *   • rcGuidedSendEventSettings maps public modes to the alloy UI values
 *     ("personalizationRequest" → "fetch", "analyticsRequest" → "collect")
 *   • discover_site detects push-based dataLayer (regressed pre-v1.5)
 */
import { test, describe, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";

import {
  standardDataElements,
  rcGuidedSendEventSettings,
  deGtmDataLayerLookup,
  deAcdlLookup,
} from "../src/api/templates.js";
import { discoverSite } from "../src/api/discovery.js";

// ── Guided event schema ─────────────────────────────────────
describe("rcGuidedSendEventSettings — maps public mode to alloy UI value", () => {
  test("personalizationRequest → guidedEvent: 'fetch'", () => {
    const s = JSON.parse(
      rcGuidedSendEventSettings({
        xdmDeName: "X",
        mode: "personalizationRequest",
        dataDeName: "D",
      })
    );
    assert.equal(s.guidedEventsEnabled, true);
    assert.equal(s.guidedEvent, "fetch");
    assert.equal(s.renderDecisions, true);
    assert.equal(s.sendDisplayEvent, true, "personalization mode should auto-fire display events");
  });

  test("analyticsRequest → guidedEvent: 'collect'", () => {
    const s = JSON.parse(
      rcGuidedSendEventSettings({ xdmDeName: "X", mode: "analyticsRequest" })
    );
    assert.equal(s.guidedEvent, "collect");
    assert.equal(s.renderDecisions, false);
    assert.equal(s.sendDisplayEvent, false, "analytics mode does not need display events");
  });

  test("sendDisplayEvent explicit override wins", () => {
    const s = JSON.parse(
      rcGuidedSendEventSettings({
        xdmDeName: "X",
        mode: "personalizationRequest",
        sendDisplayEvent: false,
      })
    );
    assert.equal(s.sendDisplayEvent, false);
  });

  test("xdm + data are %DE name% refs, not literals", () => {
    const s = JSON.parse(
      rcGuidedSendEventSettings({
        xdmDeName: "XDM - Page View",
        mode: "personalizationRequest",
        dataDeName: "Target - Send Event Data",
      })
    );
    assert.equal(s.xdm, "%XDM - Page View%");
    assert.equal(s.data, "%Target - Send Event Data%");
  });
});

// ── Data-layer flavor branching in standardDataElements ─────
describe("standardDataElements — flavor branching", () => {
  const baseInput = {
    pageNamePath: "page.name",
    crmIdPath: "user.profileID",
  };

  test("flavor:'ceddl' (default) produces JS Variable DE for Page-Name", () => {
    const des = standardDataElements(baseInput);
    const pageName = des.find((d) => d.name === "Page - Name")!;
    assert.equal(
      pageName.delegateDescriptorId,
      "core::dataElements::javascript-variable"
    );
    assert.equal(JSON.parse(pageName.settings).path, "page.name");
  });

  test("flavor:'gtm' produces custom-code DE that walks dataLayer[]", () => {
    const des = standardDataElements({
      ...baseInput,
      dataLayerFlavor: "gtm",
      gtmEventName: "pageView",
    });
    const pageName = des.find((d) => d.name === "Page - Name")!;
    assert.equal(
      pageName.delegateDescriptorId,
      "core::dataElements::custom-code"
    );
    const src = JSON.parse(pageName.settings).source;
    assert.ok(src.includes("dataLayer"));
    assert.ok(src.includes('e.event === "pageView"'));
    assert.ok(src.includes("dataLayer.length - 1"), "should walk array newest-first");
  });

  test("flavor:'acdl' produces custom-code DE calling getState", () => {
    const des = standardDataElements({
      ...baseInput,
      dataLayerFlavor: "acdl",
    });
    const pageName = des.find((d) => d.name === "Page - Name")!;
    assert.equal(
      pageName.delegateDescriptorId,
      "core::dataElements::custom-code"
    );
    const src = JSON.parse(pageName.settings).source;
    assert.ok(src.includes("adobeDataLayer"));
    assert.ok(src.includes("getState"));
  });

  test("flavor:'custom' produces custom-code DE with literal expression", () => {
    const des = standardDataElements({
      pageNamePath: "myWeirdGlobal.stuff.pageName",
      crmIdPath: "myWeirdGlobal.user.id",
      dataLayerFlavor: "custom",
    });
    const pageName = des.find((d) => d.name === "Page - Name")!;
    assert.equal(
      pageName.delegateDescriptorId,
      "core::dataElements::custom-code"
    );
    const src = JSON.parse(pageName.settings).source;
    assert.ok(src.includes("myWeirdGlobal.stuff.pageName"));
  });

  test("User - CRM ID also branches on flavor", () => {
    const des = standardDataElements({
      ...baseInput,
      dataLayerFlavor: "gtm",
    });
    const crm = des.find((d) => d.name === "User - CRM ID")!;
    assert.equal(crm.delegateDescriptorId, "core::dataElements::custom-code");
  });
});

// ── Runtime execution of generated GTM lookup code ──────────
describe("deGtmDataLayerLookup — runtime execution", () => {
  function evalIife(source: string, ctx: object): unknown {
    // Wrap in a function so `return` inside the source works.
    const context = vm.createContext(ctx);
    return vm.runInContext(`(function(){${source}})()`, context);
  }

  test("finds newest matching event", () => {
    const src = deGtmDataLayerLookup({
      path: "page.name",
      eventName: "pageView",
      defaultValue: "unknown",
    });
    const result = evalIife(src, {
      dataLayer: [
        { event: "gtm.load" },
        { event: "pageView", page: { name: "Home" } },
        { event: "pageView", page: { name: "PDP" } },
      ],
    });
    assert.equal(result, "PDP", "walks newest-first, returns most recent");
  });

  test("returns default when no match", () => {
    const src = deGtmDataLayerLookup({
      path: "page.name",
      eventName: "pageView",
      defaultValue: "unknown",
    });
    const result = evalIife(src, {
      dataLayer: [{ event: "click", target: "button" }],
    });
    assert.equal(result, "unknown");
  });

  test("returns default when dataLayer missing", () => {
    const src = deGtmDataLayerLookup({
      path: "page.name",
      eventName: "pageView",
      defaultValue: "unknown",
    });
    const result = evalIife(src, {});
    assert.equal(result, "unknown");
  });

  test("handles the Luma-style push", () => {
    // Mimics the actual Luma push the user showed
    const src = deGtmDataLayerLookup({
      path: "page.name",
      eventName: "pageView",
      defaultValue: "unknown",
    });
    const result = evalIife(src, {
      dataLayer: [
        {
          event: "pageView",
          pageType: "home",
          user: { loggedIn: false },
          page: {
            name: "Home",
            url: "https://luma.enablementadobe.com/",
            path: "/",
            title: "Luma - Performance Fabrics",
          },
          ecommerce: {},
          timestamp: "2026-07-03T09:01:03.903Z",
        },
      ],
    });
    assert.equal(result, "Home");
  });

  test("no-event-filter version scans every entry", () => {
    const src = deGtmDataLayerLookup({
      path: "user.id",
      defaultValue: "",
    });
    const result = evalIife(src, {
      dataLayer: [{ user: { id: "abc123" } }, { some: "other" }],
    });
    assert.equal(result, "abc123");
  });
});

// ── deAcdlLookup runtime ────────────────────────────────────
describe("deAcdlLookup — runtime execution", () => {
  test("uses getState() when available", () => {
    const src = deAcdlLookup("page.name", "unknown");
    const context = vm.createContext({
      adobeDataLayer: { getState: (path: string) => (path === "page.name" ? "About" : null) },
    });
    const result = vm.runInContext(`(function(){${src}})()`, context);
    assert.equal(result, "About");
  });

  test("falls back to array walk when no getState", () => {
    const src = deAcdlLookup("page.name", "unknown");
    const arr: object[] = [{ page: { name: "Contact" } }];
    const context = vm.createContext({ adobeDataLayer: arr });
    const result = vm.runInContext(`(function(){${src}})()`, context);
    assert.equal(result, "Contact");
  });
});

// ── discover_site push-based dataLayer detection ────────────
describe("discover_site — GTM push-based detection (v1.5)", () => {
  let server: Server;
  let baseUrl = "";

  before(async () => {
    server = createServer((req, res) => {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html");
      // Simulates a GTM-migrated site: dataLayer.push(...) but no
      // dataLayer = [...] assignment. Pre-v1.5 the regex missed this.
      res.end(`<!DOCTYPE html><html><body>
        <script>
          window.dataLayer = window.dataLayer || [];
          dataLayer.push({
            event: "pageView",
            page: { name: "Home", url: window.location.href }
          });
        </script>
      </body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  test("detects flavor:'gtm' from .push() pattern", async () => {
    const r = await discoverSite(baseUrl);
    assert.equal(r.detected.data_layer_flavor, "gtm");
  });

  test("recommends flavor:'gtm' + gtmEventName:'pageView'", async () => {
    const r = await discoverSite(baseUrl);
    assert.equal(r.recommended_setup.dataLayerFlavor, "gtm");
    assert.equal(r.recommended_setup.gtmEventName, "pageView");
  });

  test("recommended sub-paths are event-relative (not global dataLayer.*)", async () => {
    const r = await discoverSite(baseUrl);
    assert.ok(!r.recommended_setup.pageNamePath.includes("dataLayer"));
    assert.ok(!r.recommended_setup.pageNamePath.startsWith("digitalData"));
    assert.equal(r.recommended_setup.pageNamePath, "page.name");
  });
});
