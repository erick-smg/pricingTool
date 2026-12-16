import { createElement } from "@lwc/engine-dom";
import { getRecord } from "lightning/uiRecordApi";
import PricingTool from "c/pricingTool";
import getExistingLineItems from "@salesforce/apex/PricingToolController.getExistingLineItems";
import {
  computeBaseQuote,
  computeRatingsReviews,
  computeCommunityQuote
} from "c/pricingEngine";
import { exportQuoteToPowerPoint } from "c/pptxExport";

jest.mock("c/pptxExport", () => ({
  exportQuoteToPowerPoint: jest.fn()
}));

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

async function flush() {
  return Promise.resolve();
}

function createTool() {
  const element = createElement("c-pricing-tool", { is: PricingTool });
  document.body.appendChild(element);
  return element;
}

describe("c-pricing-tool", () => {
  afterEach(() => {
    while (document.body.firstChild) {
      document.body.removeChild(document.body.firstChild);
    }
  });

  it("renders with a default service tier, term, and location count", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    expect(locationsInput.value).toBe(0);

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    expect(serviceTierCombobox.value).toBe("Foundational");
    expect(
      serviceTierCombobox.options.map((option) => option.value)
    ).toEqual(["Foundational", "Advanced", "Elite"]);

    const termCombobox = element.shadowRoot.querySelector(
      '[data-id="term-combobox"]'
    );
    expect(termCombobox.value).toBe("36");
  });

  it("links to the seller guide in a new tab, by relative path so it resolves per-org", async () => {
    const element = createTool();
    await flush();

    const link = element.shadowRoot.querySelector(
      '[data-id="seller-guide-link"]'
    );
    expect(link).not.toBeNull();
    expect(link.getAttribute("href")).toBe(
      "/lightning/r/ContentDocument/069Ud00000idtptIAA/view"
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("keeps the Service Tier combobox visible at every location count, including above 5,000", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 6000;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="service-tier-combobox"]')
    ).not.toBeNull();
  });

  it("shows a custom-pricing warning above the 5,000-location rate card ceiling", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 6000;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const banner = element.shadowRoot.querySelector(".slds-notify_alert");
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain("custom pricing");
  });

  it("prices the Elite service tier off its own rate card (no more $0/TBD placeholder)", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 500;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    serviceTierCombobox.dispatchEvent(
      new CustomEvent("change", { detail: { value: "Elite" } })
    );
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="quoted-price-annual"]')
        .value
    ).toBe(computeBaseQuote("Elite", 500, "36").totalAnnual);
  });

  it("applies the term premium when a shorter term is selected", async () => {
    const element = createTool();
    await flush();

    const termCombobox = element.shadowRoot.querySelector(
      '[data-id="term-combobox"]'
    );
    termCombobox.dispatchEvent(
      new CustomEvent("change", { detail: { value: "12" } })
    );
    await flush();

    expect(termCombobox.value).toBe("12");
  });

  it("reveals Agent Experience and the Number of Agents band picklist once AgentTrack is checked", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="agent-count-band-combobox"]')
    ).toBeNull();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="agent-track-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const bandCombobox = element.shadowRoot.querySelector(
      '[data-id="agent-count-band-combobox"]'
    );
    expect(bandCombobox).not.toBeNull();
    expect(bandCombobox.value).toBe("0-60");
    expect(bandCombobox.options.map((option) => option.value)).toEqual([
      "0-60",
      "60-100",
      "100-200"
    ]);
  });

  it("reveals the Reputation Management tier and extras once toggled on", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="rr-tier-radio-group"]')
    ).toBeNull();

    const toggle = element.shadowRoot.querySelector('[data-id="rr-toggle"]');
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const tierGroup = element.shadowRoot.querySelector(
      '[data-id="rr-tier-radio-group"]'
    );
    expect(tierGroup).not.toBeNull();

    const extrasGroup = element.shadowRoot.querySelector(
      '[data-id="reputation-extras"]'
    );
    expect(extrasGroup).not.toBeNull();
    expect(extrasGroup.options.map((option) => option.value)).toEqual([
      "listingsManagement",
      "localPages"
    ]);
  });

  it("reveals the Ignite EX item checklist once toggled on, and a Pulse quantity input once Pulse is selected", async () => {
    const element = createTool();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="ignite-ex-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const itemsGroup = element.shadowRoot.querySelector(
      '[data-id="ignite-ex-items"]'
    );
    expect(itemsGroup).not.toBeNull();
    expect(
      element.shadowRoot.querySelector('[data-id="ignite-ex-pulse-quantity"]')
    ).toBeNull();

    itemsGroup.dispatchEvent(
      new CustomEvent("change", { detail: { value: ["pulse"] } })
    );
    await flush();

    const pulseInput = element.shadowRoot.querySelector(
      '[data-id="ignite-ex-pulse-quantity"]'
    );
    expect(pulseInput).not.toBeNull();

    pulseInput.value = 2;
    pulseInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    // Pulse = a flat $20,000 each, one-time -> 2 pulses = $40,000.
    expect(
      element.shadowRoot.querySelector('[data-id="quoted-price-annual"]')
    ).not.toBeNull();
    const rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    const pulseRow = Array.from(rows).find((row) =>
      row.textContent.includes("Pulse")
    );
    expect(pulseRow).not.toBeUndefined();
    expect(pulseRow.textContent).toContain("(one-time)");
    expect(
      pulseRow.querySelector("lightning-formatted-number").value
    ).toBe(40000);
  });

  it("reveals Ignite Digital's extras checklist once toggled on", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="ignite-digital-extras"]')
    ).toBeNull();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const extrasGroup = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-extras"]'
    );
    expect(extrasGroup).not.toBeNull();
    expect(extrasGroup.options.map((option) => option.value)).toEqual([
      "mouseflowConfig",
      "contactUs"
    ]);
  });

  it("prices Mouseflow Config by its own tier and Contact Us (Inform) as a flat $30,000/year, each as its own line item", async () => {
    const element = createTool();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const extrasGroup = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-extras"]'
    );
    extrasGroup.dispatchEvent(
      new CustomEvent("change", {
        detail: { value: ["mouseflowConfig", "contactUs"] }
      })
    );
    await flush();

    const rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    const mouseflowRow = Array.from(rows).find((row) =>
      row.textContent.includes("Mouseflow Config")
    );
    const contactUsRow = Array.from(rows).find((row) =>
      row.textContent.includes("Contact Us")
    );
    // Essential is Mouseflow Config's default tier -> $45,000.
    expect(
      mouseflowRow.querySelector("lightning-formatted-number").value
    ).toBe(45000);
    expect(
      contactUsRow.querySelector("lightning-formatted-number").value
    ).toBe(30000);
  });

  it("reveals the Mouseflow Config tier picker only once Mouseflow is selected, and re-prices independently of Service Tier", async () => {
    const element = createTool();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="mouseflow-tier-radio-group"]')
    ).toBeNull();

    const extrasGroup = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-extras"]'
    );
    extrasGroup.dispatchEvent(
      new CustomEvent("change", { detail: { value: ["mouseflowConfig"] } })
    );
    await flush();

    const tierGroup = element.shadowRoot.querySelector(
      '[data-id="mouseflow-tier-radio-group"]'
    );
    expect(tierGroup).not.toBeNull();
    expect(tierGroup.value).toBe("Essential");
    expect(tierGroup.options.map((option) => option.value)).toEqual([
      "Essential",
      "Advanced",
      "Elite"
    ]);

    // Switching the quote's Service Tier must NOT affect Mouseflow's price.
    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    serviceTierCombobox.dispatchEvent(
      new CustomEvent("change", { detail: { value: "Elite" } })
    );
    await flush();

    let mouseflowRow = Array.from(
      element.shadowRoot.querySelectorAll(".slds-theme_shade table tbody tr")
    ).find((row) => row.textContent.includes("Mouseflow Config"));
    expect(
      mouseflowRow.querySelector("lightning-formatted-number").value
    ).toBe(45000);

    // Switching Mouseflow's own tier does re-price it.
    tierGroup.dispatchEvent(
      new CustomEvent("change", { detail: { value: "Elite" } })
    );
    await flush();

    mouseflowRow = Array.from(
      element.shadowRoot.querySelectorAll(".slds-theme_shade table tbody tr")
    ).find((row) => row.textContent.includes("Mouseflow Config"));
    expect(
      mouseflowRow.querySelector("lightning-formatted-number").value
    ).toBe(110000);
  });

  it("prices Add'l Surveys at a flat $30,000/survey, revealing the survey type checklist only once a quantity is entered", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="additional-survey-types"]')
    ).toBeNull();

    const qtyInput = element.shadowRoot.querySelector(
      '[data-field="additionalSurveys"]'
    );
    qtyInput.value = 2;
    qtyInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const typesGroup = element.shadowRoot.querySelector(
      '[data-id="additional-survey-types"]'
    );
    expect(typesGroup).not.toBeNull();
    expect(typesGroup.options.map((option) => option.value)).toEqual([
      "postship",
      "closeTheLoop"
    ]);

    const addOnRow = Array.from(
      element.shadowRoot.querySelectorAll('[data-id="add-ons-table"] tbody tr')
    ).find((row) => row.textContent.includes("Add'l Surveys"));
    expect(addOnRow).not.toBeUndefined();
    // 2 surveys x $30,000/survey = $60,000/yr -> at the default 0 (treated as 1)
    // locations, that's $5,000/loc/mo.
    expect(
      addOnRow.querySelector("lightning-formatted-number").value
    ).toBe(5000);

    qtyInput.value = 0;
    qtyInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="additional-survey-types"]')
    ).toBeNull();
  });

  it("hides the add-ons table entirely until at least one add-on is selected", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="add-ons-table"]')
    ).toBeNull();

    const qtyInput = element.shadowRoot.querySelector(
      '[data-field="additionalBrands"]'
    );
    qtyInput.value = 1;
    qtyInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const table = element.shadowRoot.querySelector('[data-id="add-ons-table"]');
    expect(table).not.toBeNull();
    const rows = table.querySelectorAll("tbody tr");
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain("Add'l Brands");
  });

  it("caps the modeled discount % at 10", async () => {
    const element = createTool();
    await flush();

    const discountInput = element.shadowRoot.querySelector(
      '[data-id="discount-input"]'
    );
    discountInput.value = 35;
    discountInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(discountInput.value).toBe(10);
  });

  it("shows the setup fee checkbox label with the computed (not flat) amount", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 800;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const setupFeeToggle = element.shadowRoot.querySelector(
      '[data-id="setup-fee-toggle"]'
    );
    // $5,000 base + $10 x 800 committed locations = $13,000
    expect(setupFeeToggle.label).toContain("13,000");
  });

  it("labels the Case Management add-on as Case Premium", async () => {
    const element = createTool();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="case-management-toggle"]'
    );
    expect(toggle.label).toContain("Case Premium");
  });

  it("allows manually toggling Ignite EX, Case Premium, and the setup fee", async () => {
    const element = createTool();
    await flush();

    const igniteExToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-ex-toggle"]'
    );
    igniteExToggle.checked = true;
    igniteExToggle.dispatchEvent(new CustomEvent("change"));

    const caseManagementToggle = element.shadowRoot.querySelector(
      '[data-id="case-management-toggle"]'
    );
    caseManagementToggle.checked = true;
    caseManagementToggle.dispatchEvent(new CustomEvent("change"));

    const setupFeeToggle = element.shadowRoot.querySelector(
      '[data-id="setup-fee-toggle"]'
    );
    setupFeeToggle.checked = true;
    setupFeeToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(igniteExToggle.checked).toBe(true);
    expect(caseManagementToggle.checked).toBe(true);
    expect(setupFeeToggle.checked).toBe(true);
  });

  it("requires locations before Add Products to Opportunity is enabled, since the base package is always part of the quote", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    const setupFeeToggle = element.shadowRoot.querySelector(
      '[data-id="setup-fee-toggle"]'
    );
    setupFeeToggle.checked = true;
    setupFeeToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    let addButton = element.shadowRoot.querySelector(
      '[data-id="add-products-button"]'
    );
    expect(addButton.disabled).toBe(true);

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 500;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    addButton = element.shadowRoot.querySelector(
      '[data-id="add-products-button"]'
    );
    expect(addButton.disabled).toBe(false);
  });

  it("prices the base package off the selected Service Tier's rate card, and re-prices it when the tier changes", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 500;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const foundationalAnnual = computeBaseQuote(
      "Foundational",
      500,
      "36"
    ).totalAnnual;
    const foundationalMonthly = Math.round(foundationalAnnual / 12);
    const foundationalPerLocation = round2(foundationalMonthly / 500);

    let perLocationEl = element.shadowRoot.querySelector(
      '[data-id="quoted-price-per-location"]'
    );
    expect(perLocationEl.value).toBe(foundationalPerLocation);

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    serviceTierCombobox.dispatchEvent(
      new CustomEvent("change", { detail: { value: "Advanced" } })
    );
    await flush();

    const advancedAnnual = computeBaseQuote("Advanced", 500, "36").totalAnnual;
    const advancedMonthly = Math.round(advancedAnnual / 12);
    const advancedPerLocation = round2(advancedMonthly / 500);

    perLocationEl = element.shadowRoot.querySelector(
      '[data-id="quoted-price-per-location"]'
    );
    expect(perLocationEl.value).toBe(advancedPerLocation);
    expect(advancedPerLocation).not.toBe(foundationalPerLocation);
  });

  it("shows the Ignite Communities calculator only when the toggle is on, defaulting to the Starter tier", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="community-tier-combobox"]')
    ).toBeNull();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const tierCombobox = element.shadowRoot.querySelector(
      '[data-id="community-tier-combobox"]'
    );
    expect(tierCombobox).not.toBeNull();
    expect(tierCombobox.value).toBe("DIY");

    expect(
      element.shadowRoot.querySelector('[data-id="community-members-input"]')
        .value
    ).toBe(1000);
    expect(
      element.shadowRoot.querySelector('[data-id="community-cpa-input"]').value
    ).toBe(7.92);
    expect(
      element.shadowRoot.querySelector('[data-id="community-briefs-input"]')
        .value
    ).toBe(2);
    expect(
      element.shadowRoot.querySelector(
        '[data-id="community-diy-projects-input"]'
      ).value
    ).toBe(48);
  });

  it("offers only the Starter, Foundation, and Advanced community tiers", async () => {
    const element = createTool();
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const tierCombobox = element.shadowRoot.querySelector(
      '[data-id="community-tier-combobox"]'
    );
    expect(tierCombobox.options.map((option) => option.value)).toEqual([
      "DIY",
      "Foundation",
      "Advanced"
    ]);
  });

  it("renders the workbook line breakdown, converted from GBP to USD", async () => {
    const element = createTool();
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rows = element.shadowRoot.querySelectorAll(
      '[data-id="community-quote-table"] tbody tr'
    );
    // Platform Licence, Recruitment & Tagging, Incentives, Service Level. No AGILE or
    // CONSULTANCY projects and no discount on the Starter tier.
    expect(rows.length).toBe(4);

    const amounts = Array.from(
      element.shadowRoot.querySelectorAll(
        '[data-id="community-quote-table"] tbody lightning-formatted-number'
      )
    ).map((el) => el.value);
    expect(amounts).toEqual([52800, 10560, 5385.6, 4950]);
  });

  it("adds an AGILE line and a tier discount line on the Advanced tier", async () => {
    const element = createTool();
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const tierCombobox = element.shadowRoot.querySelector(
      '[data-id="community-tier-combobox"]'
    );
    tierCombobox.dispatchEvent(
      new CustomEvent("change", { detail: { value: "Advanced" } })
    );
    await flush();

    const amounts = Array.from(
      element.shadowRoot.querySelectorAll(
        '[data-id="community-quote-table"] tbody lightning-formatted-number'
      )
    ).map((el) => el.value);
    // Platform, Recruitment, Incentives, Service Level, AGILE, CONSULTANCY, discount.
    expect(amounts).toEqual([
      52800, 10560, 5385.6, 29975.88, 39600, 47256, -8481.59
    ]);
  });

  it("shows the per-additional-community recruitment inputs only once more than one community is quoted", async () => {
    const element = createTool();
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector(
        '[data-id="community-additional-recruitment-input"]'
      )
    ).toBeNull();

    const marketsInput = element.shadowRoot.querySelector(
      '[data-id="community-markets-input"]'
    );
    marketsInput.value = 2;
    marketsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector(
        '[data-id="community-additional-recruitment-input"]'
      )
    ).not.toBeNull();
    expect(
      element.shadowRoot.querySelector(
        '[data-id="community-additional-incentives-input"]'
      )
    ).not.toBeNull();
  });

  it("formats every quoted amount in USD until the Opportunity says otherwise", async () => {
    const element = createTool();
    await flush();

    const formatted = Array.from(
      element.shadowRoot.querySelectorAll("lightning-formatted-number")
    ).filter((el) => el.formatStyle === "currency");
    expect(formatted.length).toBeGreaterThan(0);
    formatted.forEach((el) => expect(el.currencyCode).toBe("USD"));
  });

  it("tells the rep a Renewal's product total will be set to the GRR Baseline", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    const notice = () =>
      element.shadowRoot.querySelector('[data-id="renewal-total-notice"]');
    expect(notice()).toBeNull();

    getRecord.emit({
      fields: {
        Type: { value: "Renewal" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null },
        CurrencyIsoCode: { value: "USD" },
        Preceding_Amount__c: { value: 125000 }
      }
    });
    await flush();

    expect(notice()).not.toBeNull();
    expect(notice().textContent).toContain("GRR Baseline of $125,000");
  });

  it("blocks adding products on a Renewal with no GRR Baseline", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Renewal" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: 100 },
        CurrencyIsoCode: { value: "USD" },
        Preceding_Amount__c: { value: null }
      }
    });
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="renewal-total-notice"]')
        .textContent
    ).toContain("no GRR Baseline yet");
    expect(
      element.shadowRoot.querySelector('[data-id="add-products-button"]')
        .disabled
    ).toBe(true);
  });

  it("switches every quoted amount to the Opportunity's currency", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null },
        CurrencyIsoCode: { value: "GBP" }
      }
    });
    await flush();

    const formatted = Array.from(
      element.shadowRoot.querySelectorAll("lightning-formatted-number")
    ).filter((el) => el.formatStyle === "currency");
    expect(formatted.length).toBeGreaterThan(0);
    formatted.forEach((el) => expect(el.currencyCode).toBe("GBP"));
  });

  it("prices the add-on labels in the Opportunity's currency", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    const surveysInput = element.shadowRoot.querySelector(
      '[data-field="additionalSurveys"]'
    );
    expect(surveysInput.label).toBe("Add'l Surveys ($30,000/survey)");

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null },
        CurrencyIsoCode: { value: "EUR" }
      }
    });
    await flush();

    expect(surveysInput.label).toContain("30,000");
    expect(surveysInput.label).not.toContain("$");
    expect(
      element.shadowRoot.querySelector('[data-id="case-management-toggle"]')
        .label
    ).not.toContain("$");
  });

  it("passes the Opportunity currency through to the PowerPoint export", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null },
        CurrencyIsoCode: { value: "CAD" }
      }
    });
    await flush();

    element.shadowRoot
      .querySelector('[data-id="export-pptx-button"]')
      .dispatchEvent(new CustomEvent("click"));
    await flush();

    expect(exportQuoteToPowerPoint).toHaveBeenCalled();
    const payload = exportQuoteToPowerPoint.mock.calls.slice(-1)[0][0];
    expect(payload.currencyCode).toBe("CAD");
  });

  it("labels the Communities money inputs with the Opportunity currency instead of a formatter", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null },
        CurrencyIsoCode: { value: "GBP" }
      }
    });
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const cpaInput = element.shadowRoot.querySelector(
      '[data-id="community-cpa-input"]'
    );
    expect(cpaInput.label).toBe("Cost per Acquisition (GBP)");
    // The lightning-input currency formatter always renders the viewer locale currency,
    // so none of these fields may set it.
    expect(cpaInput.formatter).toBeUndefined();
    expect(
      element.shadowRoot.querySelector('[data-id="community-diy-cost-input"]')
        .label
    ).toBe("Cost per DIY Project (GBP)");
    expect(
      element.shadowRoot.querySelector(
        '[data-id="community-brief-incentive-input"]'
      ).label
    ).toBe("Incentive per Brief (GBP)");
  });

  it("shows the SMS Survey Invite detail block only when the add-on is toggled on", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="sms-survey-invites-input"]')
    ).toBeNull();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    expect(smsToggle.label).toBe(
      "SMS Survey Invite ($1,000/mo for 100,000 invites)"
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    expect(invitesInput).not.toBeNull();
    expect(invitesInput.value).toBe(100000);
    expect(
      element.shadowRoot.querySelector('[data-id="sms-survey-invite-monthly"]')
        .value
    ).toBe(1000);
    expect(
      element.shadowRoot.querySelector('[data-id="sms-survey-invite-annual"]')
        .value
    ).toBe(12000);
  });

  it("says how much headroom is left before the first overage charge", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    invitesInput.value = 80000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const summary = invitesInput.parentElement.querySelector("p").textContent;
    expect(summary).toContain("20,000 invites of headroom");
    expect(summary).toContain("100,001 invites");
  });

  it("says where the next overage charge lands once a block is already bought", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    invitesInput.value = 120000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const summary = invitesInput.parentElement.querySelector("p").textContent;
    expect(summary).toContain("1 overage block");
    expect(summary).toContain("30,000 invites of headroom");
    expect(summary).toContain("150,001 invites");
  });

  it("lays out the charging thresholds and highlights the active band", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rows = Array.from(
      element.shadowRoot.querySelectorAll(
        '[data-id="sms-survey-invite-bands"] tbody tr'
      )
    );
    // Included band plus three overage bands by default.
    expect(rows.length).toBe(4);
    expect(rows[0].querySelector("th").textContent).toBe("Up to 100,000");
    expect(rows[1].querySelector("th").textContent).toBe("100,001 \u2013 150,000");
    expect(rows[2].querySelector("th").textContent).toBe("150,001 \u2013 200,000");

    const amounts = rows.map(
      (row) => row.querySelector("lightning-formatted-number").value
    );
    expect(amounts).toEqual([1000, 1600, 2200, 2800]);

    // At the default volume the included band is the active one.
    expect(rows[0].className).toContain("slds-is-selected");
    expect(rows[1].className).not.toContain("slds-is-selected");
  });

  it("moves the highlighted band and extends the table as volume grows", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    invitesInput.value = 300000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rows = Array.from(
      element.shadowRoot.querySelectorAll(
        '[data-id="sms-survey-invite-bands"] tbody tr'
      )
    );
    // Four blocks are in use, so the table runs one band past that.
    expect(rows.length).toBe(6);
    expect(rows[4].className).toContain("slds-is-selected");
    expect(rows[4].querySelector("th").textContent).toBe("250,001 \u2013 300,000");
  });

  it("adds an overage block when the monthly invite volume passes the included amount", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    invitesInput.value = 175000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="sms-survey-invite-monthly"]')
        .value
    ).toBe(2200);
    expect(
      element.shadowRoot.querySelector('[data-id="sms-survey-invite-annual"]')
        .value
    ).toBe(26400);
  });

  it("warns that SMS volumes above 500,000 a month need Product sign-off", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const warning = () =>
      element.shadowRoot.querySelector(
        '[data-id="sms-survey-invite-product-review"]'
      );
    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );

    invitesInput.value = 500000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();
    expect(warning()).toBeNull();

    invitesInput.value = 500001;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();
    expect(warning()).not.toBeNull();
    expect(warning().textContent).toContain("Jami Ferguson (Product)");
  });

  it("adds the SMS Survey Invite annual price into the quoted total", async () => {
    const element = createTool();
    await flush();

    const annualBefore = element.shadowRoot.querySelector(
      '[data-id="quoted-price-annual"]'
    ).value;

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const annualAfter = element.shadowRoot.querySelector(
      '[data-id="quoted-price-annual"]'
    ).value;
    expect(round2(annualAfter - annualBefore)).toBe(12000);
  });

  it("quotes SMS Survey Invite as one recurring line item", async () => {
    const element = createTool();
    await flush();

    const smsToggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    smsToggle.checked = true;
    smsToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    invitesInput.value = 200000;
    invitesInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    element.shadowRoot
      .querySelector('[data-id="export-pptx-button"]')
      .dispatchEvent(new CustomEvent("click"));
    await flush();

    const payload = exportQuoteToPowerPoint.mock.calls.slice(-1)[0][0];
    const smsLine = payload.lines.find(
      (line) => line.productCode === "SMS-SURVEY-INVITE"
    );
    expect(smsLine).toBeDefined();
    expect(smsLine.description).toBe(
      "SMS Survey Invite — 200,000 invites/month"
    );
    expect(smsLine.isOneTime).toBe(false);
    expect(smsLine.totalPrice).toBe(26400);
  });

  it("always shows the base package line in the Quote Summary, even with nothing else toggled on", async () => {
    const element = createTool();
    await flush();

    const rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain("Ignite Platform");
  });

  it("enables Export to PowerPoint whenever there's at least one line item, and hands it the current quote", async () => {
    const element = createTool();
    await flush();

    const exportButton = element.shadowRoot.querySelector(
      '[data-id="export-pptx-button"]'
    );
    expect(exportButton.disabled).toBe(false);

    exportButton.click();

    expect(exportQuoteToPowerPoint).toHaveBeenCalledWith(
      expect.objectContaining({
        locations: 0,
        serviceTier: "Foundational",
        lines: expect.any(Array),
        recurringTotal: expect.any(Number),
        grandTotal: expect.any(Number)
      })
    );
  });

  it("adds a row to the quote summary for each additional toggled product", async () => {
    const element = createTool();
    await flush();

    let rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    expect(rows.length).toBe(1);

    const caseManagementToggle = element.shadowRoot.querySelector(
      '[data-id="case-management-toggle"]'
    );
    caseManagementToggle.checked = true;
    caseManagementToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    expect(rows.length).toBe(2);
  });

  it("adds no line item for Ignite Digital by itself - only its selected components are priced", async () => {
    const element = createTool();
    await flush();

    const rowsBefore = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    ).length;

    const igniteDigitalToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-toggle"]'
    );
    igniteDigitalToggle.checked = true;
    igniteDigitalToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rowsAfter = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    ).length;
    expect(rowsAfter).toBe(rowsBefore);
  });

  it("rolls Reputation Management, Ignite Communities, and Ignite Digital into the Quoted Price section's totals, not just the base package", async () => {
    const element = createTool();
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    locationsInput.value = 500;
    locationsInput.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rrToggle = element.shadowRoot.querySelector('[data-id="rr-toggle"]');
    rrToggle.checked = true;
    rrToggle.dispatchEvent(new CustomEvent("change"));

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    igniteCommunitiesToggle.checked = true;
    igniteCommunitiesToggle.dispatchEvent(new CustomEvent("change"));

    const igniteDigitalToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-toggle"]'
    );
    igniteDigitalToggle.checked = true;
    igniteDigitalToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const igniteDigitalExtras = element.shadowRoot.querySelector(
      '[data-id="ignite-digital-extras"]'
    );
    igniteDigitalExtras.dispatchEvent(
      new CustomEvent("change", { detail: { value: ["mouseflowConfig"] } })
    );
    await flush();

    const baseAnnual = computeBaseQuote("Foundational", 500, "36").totalAnnual;
    const rrAnnual = computeRatingsReviews("pro", 500).annual;
    const communityAnnual = computeCommunityQuote({
      tier: "DIY",
      numberOfMarkets: 1
    }).totalAnnual;
    // Mouseflow Config defaults to its own Essential tier -> $45,000.
    const igniteDigitalAnnual = 45000;
    const expectedAnnual = round2(
      baseAnnual + rrAnnual + communityAnnual + igniteDigitalAnnual
    );
    const expectedMonthly = Math.round(expectedAnnual / 12);
    const expectedPerLocation = round2(expectedMonthly / 500);

    expect(
      element.shadowRoot.querySelector('[data-id="quoted-price-annual"]')
        .value
    ).toBe(expectedAnnual);
    expect(
      element.shadowRoot.querySelector('[data-id="quoted-price-monthly"]')
        .value
    ).toBe(expectedMonthly);
    expect(
      element.shadowRoot.querySelector(
        '[data-id="quoted-price-per-location"]'
      ).value
    ).toBe(expectedPerLocation);
  });

  it("pre-fills Service Tier, locations, and AgentTrack from the Opportunity's existing products", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getExistingLineItems.emit([
      {
        productCode: "BASE-STD-ADV",
        quantity: 1,
        unitPrice: 330480,
        description: "Ignite Platform (Advanced) — 1000 locations"
      },
      {
        productCode: "AGENTTRACK-WEB",
        quantity: 1,
        unitPrice: 25000,
        description: "AgentTrack (Agent Experience) — 60-100 agents"
      }
    ]);
    await flush();

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    expect(locationsInput.value).toBe(1000);

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    expect(serviceTierCombobox.value).toBe("Advanced");

    const bandCombobox = element.shadowRoot.querySelector(
      '[data-id="agent-count-band-combobox"]'
    );
    expect(bandCombobox.value).toBe("60-100");
  });

  it("recovers the Advanced/Foundational tier from a legacy pre-rework Pro/Standard product code", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getExistingLineItems.emit([
      {
        productCode: "BASE-PRO-ADV",
        quantity: 1,
        unitPrice: 330480,
        description: "Pro/Advanced — 1000 locations"
      }
    ]);
    await flush();

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    expect(serviceTierCombobox.value).toBe("Advanced");
  });

  it("pre-fills Ignite Communities' tier, communities, and members recruited from the existing line item", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getExistingLineItems.emit([
      {
        productCode: "IGNITE-COMMUNITIES",
        quantity: 1,
        unitPrice: 134163.55,
        description:
          "Ignite Communities — Advanced, 2 communities, 1500 members recruited"
      }
    ]);
    await flush();

    const igniteCommunitiesToggle = element.shadowRoot.querySelector(
      '[data-id="ignite-communities-toggle"]'
    );
    expect(igniteCommunitiesToggle.checked).toBe(true);

    const tierCombobox = element.shadowRoot.querySelector(
      '[data-id="community-tier-combobox"]'
    );
    expect(tierCombobox.value).toBe("Advanced");

    expect(
      element.shadowRoot.querySelector('[data-id="community-markets-input"]')
        .value
    ).toBe(2);
    expect(
      element.shadowRoot.querySelector('[data-id="community-members-input"]')
        .value
    ).toBe(1500);
  });

  it("does not pre-fill anything when the Opportunity has no existing SMG Price Book products", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getExistingLineItems.emit([]);
    await flush();

    const serviceTierCombobox = element.shadowRoot.querySelector(
      '[data-id="service-tier-combobox"]'
    );
    expect(serviceTierCombobox.value).toBe("Foundational");
  });

  it("pre-fills Term, modeled discount, and locations from the Opportunity's stored fields", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: "24 months" },
        Discount__c: { value: 7 },
        Number_of_Locations__c: { value: 1500 }
      }
    });
    await flush();

    const termCombobox = element.shadowRoot.querySelector(
      '[data-id="term-combobox"]'
    );
    expect(termCombobox.value).toBe("24");

    const discountInput = element.shadowRoot.querySelector(
      '[data-id="discount-input"]'
    );
    expect(discountInput.value).toBe(7);

    const locationsInput = element.shadowRoot.querySelector(
      '[data-id="locations-input"]'
    );
    expect(locationsInput.value).toBe(1500);
  });

  it("caps a pre-filled discount at 10% even if the stored value is higher", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Existing Customer" },
        Term_Length__c: { value: null },
        Discount__c: { value: 15 },
        Number_of_Locations__c: { value: null }
      }
    });
    await flush();

    const discountInput = element.shadowRoot.querySelector(
      '[data-id="discount-input"]'
    );
    expect(discountInput.value).toBe(10);
  });

  it("never shows the Include Base Package checkbox for a non-Expansion Opportunity, and always requires locations", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "New Logo" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null }
      }
    });
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="include-base-package-toggle"]')
    ).toBeNull();
    expect(
      element.shadowRoot.querySelector('[data-id="service-tier-combobox"]')
    ).not.toBeNull();

    const addButton = element.shadowRoot.querySelector(
      '[data-id="add-products-button"]'
    );
    expect(addButton.disabled).toBe(true);
    expect(
      element.shadowRoot.querySelector(".slds-notify_alert").textContent
    ).toContain("the Ignite Platform base package");
  });

  it("lets an Expansion Opportunity exclude the base package and quote a standalone add-on with no locations required", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Expansion" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null }
      }
    });
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="include-base-package-toggle"]'
    );
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="service-tier-combobox"]')
    ).toBeNull();

    // With the base package excluded and nothing location-priced selected, locations
    // shouldn't block syncing a standalone one-time add-on.
    const caseManagementToggle = element.shadowRoot.querySelector(
      '[data-id="case-management-toggle"]'
    );
    caseManagementToggle.checked = true;
    caseManagementToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rows = element.shadowRoot.querySelectorAll(
      ".slds-theme_shade table tbody tr"
    );
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain("Case Premium");

    const addButton = element.shadowRoot.querySelector(
      '[data-id="add-products-button"]'
    );
    expect(addButton.disabled).toBe(false);
  });

  it("re-requires locations on an Expansion Opportunity once Reputation Management is added back in, even with the base package excluded", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Expansion" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null }
      }
    });
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="include-base-package-toggle"]'
    );
    toggle.checked = false;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const rrToggle = element.shadowRoot.querySelector('[data-id="rr-toggle"]');
    rrToggle.checked = true;
    rrToggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    const addButton = element.shadowRoot.querySelector(
      '[data-id="add-products-button"]'
    );
    expect(addButton.disabled).toBe(true);
    expect(
      element.shadowRoot.querySelector(".slds-notify_alert").textContent
    ).toContain("Reputation Management");
  });

  it("rehydrates the Include Base Package checkbox as unchecked when an existing Expansion quote has no base package line", async () => {
    const element = createTool();
    element.recordId = "006000000000001AAA";
    await flush();

    getRecord.emit({
      fields: {
        Type: { value: "Expansion" },
        Term_Length__c: { value: null },
        Discount__c: { value: null },
        Number_of_Locations__c: { value: null }
      }
    });
    await flush();

    getExistingLineItems.emit([
      {
        productCode: "CASE-MANAGEMENT",
        quantity: 1,
        unitPrice: 7500,
        description: "Case Premium"
      }
    ]);
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="include-base-package-toggle"]'
    );
    expect(toggle.checked).toBe(false);
  });
});

describe("c-pricing-tool product search", () => {
  let scrollIntoView;

  beforeEach(() => {
    scrollIntoView = jest.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    while (document.body.firstChild) {
      document.body.removeChild(document.body.firstChild);
    }
    delete Element.prototype.scrollIntoView;
  });

  async function search(element, term) {
    const input = element.shadowRoot.querySelector(
      '[data-id="product-search-input"]'
    );
    input.value = term;
    input.dispatchEvent(new CustomEvent("change", { detail: { value: term } }));
    await flush();
    return input;
  }

  function resultOptions(element) {
    return Array.from(
      element.shadowRoot.querySelectorAll("[data-result-id]")
    );
  }

  it("lists matching products for a typed word", async () => {
    const element = createTool();
    await flush();

    await search(element, "sms");

    const options = resultOptions(element);
    expect(options.map((option) => option.dataset.resultId)).toEqual([
      "sms-survey-invite"
    ]);
    expect(options[0].textContent).toContain("SMS Survey Invite");
  });

  it("matches on keywords that are not in the product name", async () => {
    const element = createTool();
    await flush();

    await search(element, "call center");

    const ids = resultOptions(element).map((option) => option.dataset.resultId);
    expect(ids).toContain("agent-track");
  });

  it("switches the product on, clears the search, and scrolls to it when a result is clicked", async () => {
    const element = createTool();
    await flush();

    await search(element, "sms");
    resultOptions(element)[0].click();
    await flush();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invite-toggle"]'
    );
    expect(toggle.checked).toBe(true);
    expect(resultOptions(element)).toHaveLength(0);
    expect(
      element.shadowRoot.querySelector('[data-id="product-search-input"]').value
    ).toBe("");

    const invitesInput = element.shadowRoot.querySelector(
      '[data-id="sms-survey-invites-input"]'
    );
    expect(invitesInput).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.contexts || scrollIntoView.mock.instances).toContain(
      invitesInput
    );
  });

  it("selects the highlighted result with Enter and adds an Ignite EX item", async () => {
    const element = createTool();
    await flush();

    const input = await search(element, "pulse");
    expect(resultOptions(element)[0].dataset.resultId).toBe("ignite-ex-pulse");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="ignite-ex-toggle"]').checked
    ).toBe(true);
    expect(
      element.shadowRoot.querySelector('[data-id="ignite-ex-items"]').value
    ).toContain("pulse");
    expect(
      element.shadowRoot.querySelector('[data-id="ignite-ex-pulse-quantity"]')
        .value
    ).toBe(1);
  });

  it("moves the highlight with the arrow keys and closes with Escape", async () => {
    const element = createTool();
    await flush();

    const input = await search(element, "ignite");
    let options = resultOptions(element);
    expect(options.length).toBeGreaterThan(1);
    expect(options[0].getAttribute("aria-selected")).toBe("true");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    await flush();
    options = resultOptions(element);
    expect(options[0].getAttribute("aria-selected")).toBe("false");
    expect(options[1].getAttribute("aria-selected")).toBe("true");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
    expect(resultOptions(element)).toHaveLength(0);
  });

  it("gives a quantity add-on a quantity of 1 when picked", async () => {
    const element = createTool();
    await flush();

    await search(element, "language");
    const option = resultOptions(element).find(
      (candidate) => candidate.dataset.resultId === "addon-additionalLanguages"
    );
    option.click();
    await flush();

    const input = element.shadowRoot.querySelector(
      '[data-field="additionalLanguages"]'
    );
    expect(input.value).toBe(1);
  });

  it("marks products that are already on the quote as Added", async () => {
    const element = createTool();
    await flush();

    const toggle = element.shadowRoot.querySelector(
      '[data-id="case-management-toggle"]'
    );
    toggle.checked = true;
    toggle.dispatchEvent(new CustomEvent("change"));
    await flush();

    await search(element, "case");
    const option = resultOptions(element).find(
      (candidate) => candidate.dataset.resultId === "case-premium"
    );
    expect(option.textContent).toContain("Added");
  });

  it("says so when nothing matches", async () => {
    const element = createTool();
    await flush();

    await search(element, "zzzz");

    expect(resultOptions(element)).toHaveLength(0);
    const message = element.shadowRoot.querySelector(
      '[data-id="product-search-no-results"]'
    );
    expect(message.textContent).toContain("zzzz");
  });
});

describe("c-pricing-tool Superorder", () => {
  afterEach(() => {
    while (document.body.firstChild) {
      document.body.removeChild(document.body.firstChild);
    }
  });

  async function check(element, dataId, checked = true) {
    const input = element.shadowRoot.querySelector(`[data-id="${dataId}"]`);
    input.checked = checked;
    input.dispatchEvent(new CustomEvent("change"));
    await flush();
  }

  function summaryRow(element, text) {
    return Array.from(element.shadowRoot.querySelectorAll("tr")).find((row) =>
      row.textContent.includes(text)
    );
  }

  it("is only offered inside Reputation Management", async () => {
    const element = createTool();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="superorder-toggle"]')
    ).toBeNull();

    await check(element, "rr-toggle");

    expect(
      element.shadowRoot.querySelector('[data-id="superorder-toggle"]')
    ).not.toBeNull();
  });

  it("adds a Pricing TBD line that does not change the quote total", async () => {
    const element = createTool();
    await flush();
    await check(element, "rr-toggle");

    const rowBefore = summaryRow(element, "Superorder");
    expect(rowBefore).toBeUndefined();
    const totalsBefore = element.shadowRoot.querySelector(
      ".slds-text-heading_medium lightning-formatted-number"
    ).value;

    await check(element, "superorder-toggle");

    const row = summaryRow(element, "Superorder");
    expect(row).toBeDefined();
    expect(row.textContent).toContain(
      "Reputation Management — Superorder (Pricing TBD)"
    );
    expect(row.querySelector('[data-id="price-tbd"]').textContent).toBe("TBD");
    expect(row.querySelector("lightning-formatted-number")).toBeNull();
    expect(
      element.shadowRoot.querySelector('[data-id="superorder-tbd-note"]')
        .textContent
    ).toContain("pricing is TBD");
    expect(
      element.shadowRoot.querySelector(
        ".slds-text-heading_medium lightning-formatted-number"
      ).value
    ).toBe(totalsBefore);
  });

  it("is cleared when Reputation Management is switched off", async () => {
    const element = createTool();
    await flush();
    await check(element, "rr-toggle");
    await check(element, "superorder-toggle");

    await check(element, "rr-toggle", false);
    expect(summaryRow(element, "Superorder")).toBeUndefined();

    await check(element, "rr-toggle");
    expect(
      element.shadowRoot.querySelector('[data-id="superorder-toggle"]').checked
    ).toBe(false);
    expect(summaryRow(element, "Superorder")).toBeUndefined();
  });

  it("can be found and added from the product search", async () => {
    const element = createTool();
    await flush();

    const input = element.shadowRoot.querySelector(
      '[data-id="product-search-input"]'
    );
    input.value = "super";
    input.dispatchEvent(new CustomEvent("change", { detail: { value: "super" } }));
    await flush();

    const option = element.shadowRoot.querySelector(
      '[data-result-id="superorder"]'
    );
    expect(option).not.toBeNull();
    option.click();
    await flush();

    expect(
      element.shadowRoot.querySelector('[data-id="rr-toggle"]').checked
    ).toBe(true);
    expect(
      element.shadowRoot.querySelector('[data-id="superorder-toggle"]').checked
    ).toBe(true);
    expect(summaryRow(element, "Superorder")).toBeDefined();
  });
});
