import { LightningElement, api, wire } from "lwc";
import { ShowToastEvent } from "lightning/platformShowToastEvent";
import { RefreshEvent } from "lightning/refresh";
import { getRecord, getFieldValue } from "lightning/uiRecordApi";
import OPPORTUNITY_TYPE_FIELD from "@salesforce/schema/Opportunity.Type";
import TERM_LENGTH_FIELD from "@salesforce/schema/Opportunity.Term_Length__c";
import DISCOUNT_FIELD from "@salesforce/schema/Opportunity.Discount__c";
import NUMBER_OF_LOCATIONS_FIELD from "@salesforce/schema/Opportunity.Number_of_Locations__c";
import CURRENCY_FIELD from "@salesforce/schema/Opportunity.CurrencyIsoCode";
import PRECEDING_AMOUNT_FIELD from "@salesforce/schema/Opportunity.Preceding_Amount__c";
import syncLineItems from "@salesforce/apex/PricingToolController.syncLineItems";
import getExistingLineItems from "@salesforce/apex/PricingToolController.getExistingLineItems";
import getCurrencyConversionRates from "@salesforce/apex/PricingToolController.getCurrencyConversionRates";
import {
  SERVICE_TIERS,
  TERM_OPTIONS,
  AGENT_COUNT_BANDS,
  RATINGS_REVIEWS_TIER_KEYS,
  RATINGS_REVIEWS_TIER_LABELS,
  MANAGED_LISTING_MANAGEMENT_REFERENCE,
  CASE_MANAGEMENT_FEE,
  ADD_ON_RATES,
  IGNITE_DIGITAL_MOUSEFLOW_FEE_BY_TIER,
  IGNITE_DIGITAL_CONTACT_US_FEE,
  SMS_SURVEY_INVITE,
  COMMUNITY_TIERS,
  COMMUNITY_TIER_SPECS,
  COMMUNITY_RECRUITMENT_DEFAULTS,
  COMMUNITY_DIY_INCENTIVE_DEFAULTS,
  COMMUNITY_AGILE_PROJECT_RATE,
  COMMUNITY_CONSULTANCY_PROJECT_RATE,
  IGNITE_EX_ITEM_KEYS,
  IGNITE_EX_ITEM_LABELS,
  IGNITE_DIGITAL_EXTRA_KEYS,
  IGNITE_DIGITAL_EXTRA_LABELS,
  IGNITE_DIGITAL_MOUSEFLOW_TIERS,
  computeBaseQuote,
  computeSetupFee,
  computeThreeYearProjection,
  computeAddOns,
  computeCallCenter,
  computeRatingsReviews,
  computeCommunityQuote,
  computeIgniteEx,
  computeIgniteDigitalExtras,
  computeSmsSurveyInvites,
  getDiscountGuidance
} from "c/pricingEngine";
import { exportQuoteToPowerPoint } from "c/pptxExport";

// "none" is never exposed in the UI (AgentTrack is a plain checkbox now) but is kept as the
// internal off-value so computeCallCenter's existing variant contract doesn't need to change.
const AGENT_TRACK_LABELS = {
  none: "None",
  web: "Agent Experience"
};

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

// The Opportunity's own currency, used whenever an amount is baked into a label rather than
// rendered by lightning-formatted-number. Falls back to a plain grouped number if the browser
// rejects the ISO code, so an unexpected currency can never blank out a label.
const DEFAULT_CURRENCY_CODE = "USD";

// Every rate in c/pricingEngine is USD. These are the fields in an engine result that hold a
// money amount and therefore need converting into the Opportunity currency; everything else a
// result carries (quantities, counts, band labels, percentages) is left untouched. Keeping
// this as an explicit allowlist is deliberate - a blanket "convert every number" would quietly
// corrupt counts like markets, agents or overage blocks.
const MONEY_FIELDS = new Set([
  "listRatePerLocationPerMonth",
  "pricePerLocationPerMonth",
  "totalMonthly",
  "totalAnnual",
  "annualTotal",
  "oneTimeTotal",
  "perLocPerMonth",
  "pricePerAgent",
  "ratePerMonth",
  "monthly",
  "annual",
  "unitPrice",
  "totalPrice",
  "amount",
  "year1",
  "year2",
  "year3",
  "threeYearTotal",
  "monthlyTotal",
  "baseMonthly",
  "overageMonthly",
  "platformFeeTotal",
  "recruitmentPerAcquisition",
  "taggingIncentiveTotal",
  "recruitmentAndTaggingTotal",
  "incentivesTotal",
  "serviceLevelTotal",
  "agileProjectsTotal",
  "consultancyProjectsTotal",
  "servicingAndSupportTotal",
  "discountableSubtotal",
  "subscriptionTierDiscount",
  "agileProjectRate",
  "consultancyProjectRate",
  "costPerAcquisition",
  "incentivePerBrief",
  "diyCostPerProject",
  "premium",
  "pro",
  "basic"
]);

function formatCurrencyAmount(value, currencyCode) {
  const amount = Number(value) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currencyCode || DEFAULT_CURRENCY_CODE,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(amount);
  } catch {
    // An unrecognized ISO code throws RangeError - fall back rather than blank the label.
    return `${currencyCode || DEFAULT_CURRENCY_CODE} ${Math.round(
      amount
    ).toLocaleString()}`;
  }
}

// Foundational/Advanced reuse the product codes from the former Standard/Foundational and
// Standard/Advanced plans so previously-synced Opportunities on those codes still round-trip.
const BASE_PACKAGE_PRODUCT_CODES = {
  Foundational: "BASE-STD-FOUND",
  Advanced: "BASE-STD-ADV",
  Elite: "BASE-ELITE"
};

// Legacy-only: the dropped Pro/Standard distinction on old synced Opportunities. Never written
// going forward - read-side only, so those records still rehydrate to a sensible tier.
// "Solution Support Only" (SOLUTION-SUPPORT) has no equivalent tier and is left unmapped; it
// simply won't be recognized on read, same graceful-degradation as any other unmapped code.
const LEGACY_BASE_PACKAGE_TIER_BY_PRODUCT_CODE = {
  "BASE-PRO-ADV": "Advanced",
  "BASE-PRO-FOUND": "Foundational"
};

const ADD_ON_PRODUCT_CODES = {
  additionalLanguageSurveys: "ADDON-LANG-SURVEY",
  additionalLanguageReports: "ADDON-LANG-REPORT",
  additionalSurveys: "ADDON-SURVEY",
  additionalSurveyRevisions: "ADDON-SURVEY-REV",
  additionalIntegrations: "ADDON-INTEGRATION",
  additionalBrands: "ADDON-BRAND",
  additionalPerformance: "ADDON-PERFORMANCE",
  additionalAgile: "ADDON-AGILE",
  additionalConsultative: "ADDON-CONSULTATIVE"
};

const AGENT_TRACK_PRODUCT_CODES = {
  web: "AGENTTRACK-WEB",
  ivr: "AGENTTRACK-IVR",
  webIvr: "AGENTTRACK-WEBIVR"
};

const RATINGS_REVIEWS_PRODUCT_CODES = {
  premium: "RR-PREMIUM",
  pro: "RR-PRO",
  basic: "RR-BASIC"
};

// Every Ignite EX line computeIgniteEx can produce, keyed by its `line.key`.
const IGNITE_EX_PRODUCT_CODES = {
  engagementOneConsultative: "EX-ENG1CONSULT",
  engagementTwoConsultative: "EX-ENG2CONSULT",
  pulse: "EX-PULSE",
  onboardSetup: "EX-ONBOARD-SETUP",
  onboardAnnual: "EX-ONBOARD-ANNUAL",
  staggeredOnboard: "EX-ONBOARD-STAGGERED",
  exitSetup: "EX-EXIT-SETUP",
  exitAnnual: "EX-EXIT-ANNUAL",
  alwaysOnSetup: "EX-ALWAYSON-SETUP",
  alwaysOnAnnual: "EX-ALWAYSON-ANNUAL",
  agileAnalysesPair: "EX-AGILE-PAIR",
  performanceInsight: "EX-PERF-INSIGHT",
  consultative: "EX-CONSULTATIVE"
};

// Onboard/Exit/Always-On each produce two lines (setup + annual) for one checkbox-group item -
// maps a synced line's key back to the item key the checkbox-group actually stores.
const IGNITE_EX_ITEM_KEY_BY_LINE_KEY = {
  engagementOneConsultative: "engagementOneConsultative",
  engagementTwoConsultative: "engagementTwoConsultative",
  pulse: "pulse",
  onboardSetup: "onboard",
  onboardAnnual: "onboard",
  staggeredOnboard: "staggeredOnboard",
  exitSetup: "exit",
  exitAnnual: "exit",
  alwaysOnSetup: "alwaysOn",
  alwaysOnAnnual: "alwaysOn",
  agileAnalysesPair: "agileAnalysesPair",
  performanceInsight: "performanceInsight",
  consultative: "consultative"
};

// Reputation Management / Ignite Digital / Add'l Surveys sub-selections have no pricing of
// their own - they're recorded as a plain "; includes X, Y" suffix on the parent line's
// description rather than as separate line items.
const REPUTATION_EXTRA_LABELS = {
  listingsManagement: "Listings Management",
  localPages: "Local pages"
};
// Superorder is its own product line under Reputation Management, but its pricing hasn't been
// set yet - it syncs at $0 so it's tracked on the Opportunity, flagged "Pricing TBD"
// everywhere it's shown. When a price is agreed, set SUPERORDER_ANNUAL_PRICE (USD, per year)
// and the line picks it up; isPriceTbd switches off on its own.
const SUPERORDER_PRODUCT_CODE = "RR-SUPERORDER";
const SUPERORDER_ANNUAL_PRICE = null;
const SUPERORDER_LABEL = "Superorder";
const ADDITIONAL_SURVEY_TYPE_LABELS = {
  postship: "Postship",
  closeTheLoop: "Close the Loop"
};

// Ignite Digital's extras ARE priced (unlike Reputation Management's/Add'l Surveys') - each
// selected extra becomes its own line item, same pattern as Ignite EX.
const IGNITE_DIGITAL_EXTRA_PRODUCT_CODES = {
  mouseflowConfig: "IGNITE-DIGITAL-MOUSEFLOW",
  contactUs: "IGNITE-DIGITAL-CONTACTUS"
};

const IGNITE_COMMUNITIES_PRODUCT_CODE = "IGNITE-COMMUNITIES";
const SMS_SURVEY_INVITE_PRODUCT_CODE = "SMS-SURVEY-INVITE";
const IGNITE_DIGITAL_PRODUCT_CODE = "IGNITE-DIGITAL";
const CASE_MANAGEMENT_PRODUCT_CODE = "CASE-MANAGEMENT";
const SETUP_FEE_PRODUCT_CODE = "SETUP";
const NEW_LOGO_OPPORTUNITY_TYPE = "New Logo";
// On an Expansion Opportunity, the customer may already own Ignite Platform - the base
// package becomes an opt-in checkbox instead of a fixed part of every quote, so a rep can
// build a standalone-add-ons quote. Every other Opportunity Type keeps the base package
// unconditionally, same as before.
const EXPANSION_OPPORTUNITY_TYPE = "Expansion";
const RENEWAL_OPPORTUNITY_TYPE = "Renewal";
const MAX_DISCOUNT_PERCENT = 10;

function reverseMap(map) {
  return Object.fromEntries(
    Object.entries(map).map(([key, value]) => [value, key])
  );
}

const REVERSE_BASE_PACKAGE_PRODUCT_CODES = {
  ...reverseMap(BASE_PACKAGE_PRODUCT_CODES),
  ...LEGACY_BASE_PACKAGE_TIER_BY_PRODUCT_CODE
};
const REVERSE_AGENT_TRACK_PRODUCT_CODES = reverseMap(
  AGENT_TRACK_PRODUCT_CODES
);
const REVERSE_RATINGS_REVIEWS_PRODUCT_CODES = reverseMap(
  RATINGS_REVIEWS_PRODUCT_CODES
);
const REVERSE_IGNITE_EX_PRODUCT_CODES = reverseMap(IGNITE_EX_PRODUCT_CODES);
const REVERSE_REPUTATION_EXTRA_LABELS = reverseMap(REPUTATION_EXTRA_LABELS);
const REVERSE_IGNITE_DIGITAL_EXTRA_PRODUCT_CODES = reverseMap(
  IGNITE_DIGITAL_EXTRA_PRODUCT_CODES
);
const REVERSE_ADDITIONAL_SURVEY_TYPE_LABELS = reverseMap(
  ADDITIONAL_SURVEY_TYPE_LABELS
);

// Term_Length__c is a picklist whose values are these exact labels, not the raw month count.
const TERM_MONTHS_BY_LABEL = Object.fromEntries(
  TERM_OPTIONS.map((term) => [term.label, String(term.months)])
);

// Not a plain reverse of ADD_ON_PRODUCT_CODES - the two language product codes both roll up
// to the single additionalLanguages input, there's no separate "surveys" vs. "reports" field.
const ADD_ON_STATE_FIELD_BY_PRODUCT_CODE = {
  "ADDON-LANG-SURVEY": "additionalLanguages",
  "ADDON-LANG-REPORT": "additionalLanguages",
  "ADDON-SURVEY": "additionalSurveys",
  "ADDON-SURVEY-REV": "additionalSurveyRevisions",
  "ADDON-INTEGRATION": "additionalIntegrations",
  "ADDON-BRAND": "additionalBrands",
  "ADDON-PERFORMANCE": "additionalPerformance",
  "ADDON-AGILE": "additionalAgile",
  "ADDON-CONSULTATIVE": "additionalConsultative"
};

function parseLocationsFromDescription(description) {
  const match = /(\d[\d,]*)\s+locations/.exec(description || "");
  return match ? Number(match[1].replace(/,/g, "")) : null;
}

function parseAgentBandFromDescription(description) {
  const match = /—\s*([\d]+-[\d]+)\s+agents/.exec(description || "");
  return match ? match[1] : "0-60";
}

function parseMouseflowTierFromDescription(description) {
  const match = /Mouseflow Config \((\w+)\)/.exec(description || "");
  return match && IGNITE_DIGITAL_MOUSEFLOW_TIERS.includes(match[1])
    ? match[1]
    : "Essential";
}

function parseIncludedExtrasFromDescription(description, keyByLabel) {
  const match = /; includes (.+)$/.exec(description || "");
  if (!match) {
    return [];
  }
  return match[1]
    .split(",")
    .map((label) => label.trim())
    .map((label) => keyByLabel[label])
    .filter(Boolean);
}

function appendIncludedExtras(description, selectedKeys, labelsByKey) {
  const labels = (selectedKeys || [])
    .map((key) => labelsByKey[key])
    .filter(Boolean);
  return labels.length > 0
    ? `${description}; includes ${labels.join(", ")}`
    : description;
}

const COMMUNITY_TIER_BY_LABEL = Object.fromEntries(
  COMMUNITY_TIERS.map((tier) => [COMMUNITY_TIER_SPECS[tier].label, tier])
);

function parseCommunityConfigurationFromDescription(description) {
  const match =
    /Ignite Communities — (.+?), (\d+) communit(?:y|ies), (\d+) members recruited/.exec(
      description || ""
    );
  if (!match) {
    return null;
  }
  const tier = COMMUNITY_TIER_BY_LABEL[match[1]];
  if (!tier) {
    return null;
  }
  return {
    tier,
    markets: Number(match[2]),
    membersRecruited: Number(match[3])
  };
}

// Monthly invite volume is the only thing worth recovering from a synced SMS line - the
// rates themselves come from the rate card, never from the stored description.
function parseSmsInvitesFromDescription(description) {
  const match = /([\d,]+) invites\/month/.exec(description || "");
  if (!match) {
    return null;
  }
  return Number(match[1].replace(/,/g, ""));
}

// Calculator fields fall back to the workbook default rather than 0 when a seller clears
// them, matching computeCommunityQuote so the displayed inputs and the price agree.
function communityInputValue(raw, fallback) {
  if (raw === "" || raw === null || raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

// ---- Product / feature search ----
// Every entry a seller can jump to from the search box. `select` switches the product on (the
// same state changes its own checkbox/input handler makes) and `focus` names the control to
// scroll to afterwards, so the seller lands right where they finish configuring it. Keywords
// are extra words sellers actually type ("employee", "text", "reviews") that aren't in the label.
const SEARCH_RESULT_LIMIT = 8;

function enableIgniteExItem(cmp, key) {
  cmp.igniteExEnabled = true;
  if (!cmp.igniteExSelectedItems.includes(key)) {
    cmp.igniteExSelectedItems = [...cmp.igniteExSelectedItems, key];
  }
  if (key === "pulse" && !cmp.igniteExPulseQuantity) {
    cmp.igniteExPulseQuantity = 1;
  }
}

function enableIgniteDigitalExtra(cmp, key) {
  cmp.igniteDigitalEnabled = true;
  if (!cmp.igniteDigitalExtras.includes(key)) {
    cmp.igniteDigitalExtras = [...cmp.igniteDigitalExtras, key];
  }
}

function enableReputationExtra(cmp, key) {
  cmp.ratingsReviewsEnabled = true;
  if (!cmp.reputationManagementExtras.includes(key)) {
    cmp.reputationManagementExtras = [...cmp.reputationManagementExtras, key];
  }
}

// A quantity add-on is "added" by giving it a quantity of 1 when it has none, which the
// seller can then adjust in the focused input.
function addOnSearchEntry(field, label, keywords) {
  return {
    id: `addon-${field}`,
    label,
    group: "Add-On",
    keywords,
    focus: `[data-field="${field}"]`,
    select: (cmp) => {
      if (!cmp[field]) {
        cmp[field] = 1;
      }
    },
    isActive: (cmp) => cmp[field] > 0
  };
}

function igniteExSearchEntry(key, keywords, focus = '[data-id="ignite-ex-items"]') {
  return {
    id: `ignite-ex-${key}`,
    label: IGNITE_EX_ITEM_LABELS[key],
    group: "Ignite EX",
    keywords: `ex employee experience ${keywords}`,
    focus,
    select: (cmp) => enableIgniteExItem(cmp, key),
    isActive: (cmp) =>
      cmp.igniteExEnabled && cmp.igniteExSelectedItems.includes(key)
  };
}

const SEARCH_CATALOG = [
  {
    id: "locations",
    label: "Locations",
    group: "Quote",
    keywords: "stores sites units count number of locations",
    focus: '[data-id="locations-input"]'
  },
  {
    id: "service-tier",
    label: "Service Tier",
    group: "Ignite Platform",
    keywords: "foundational advanced elite package base platform level",
    focus: '[data-id="service-tier-combobox"]',
    select: (cmp) => {
      cmp.includeBasePackage = true;
    }
  },
  {
    id: "term",
    label: "Term",
    group: "Ignite Platform",
    keywords: "contract length months years 12 24 36 duration",
    focus: '[data-id="term-combobox"]',
    select: (cmp) => {
      cmp.includeBasePackage = true;
    }
  },
  addOnSearchEntry(
    "additionalLanguages",
    "Additional Languages",
    "language translation spanish french multilingual"
  ),
  addOnSearchEntry(
    "additionalSurveys",
    "Additional Surveys",
    "survey postship close the loop ctl"
  ),
  addOnSearchEntry(
    "additionalSurveyRevisions",
    "Additional Survey Revisions",
    "survey revision change edit"
  ),
  addOnSearchEntry(
    "additionalIntegrations",
    "Additional Integrations",
    "integration api data feed connector"
  ),
  addOnSearchEntry("additionalBrands", "Additional Brands", "brand banner concept"),
  addOnSearchEntry(
    "additionalPerformance",
    "Additional Performance",
    "performance insight"
  ),
  addOnSearchEntry("additionalAgile", "Additional Agile", "agile analysis research"),
  addOnSearchEntry(
    "additionalConsultative",
    "Additional Consultative",
    "consultative consulting analyst"
  ),
  {
    id: "agent-track",
    label: "AgentTrack",
    group: "Ignite Add-On",
    keywords: "agent track call center contact center agents phone",
    focus: '[data-id="agent-count-band-combobox"]',
    select: (cmp) => {
      cmp.agentTrackEnabled = true;
      cmp.agentTrackVariant = "web";
    },
    isActive: (cmp) => cmp.agentTrackEnabled
  },
  {
    id: "reputation-management",
    label: "Reputation Management",
    group: "Ignite Add-On",
    keywords: "ratings reviews r&r rr online reviews google yelp premium pro basic",
    focus: '[data-id="rr-tier-radio-group"]',
    select: (cmp) => {
      cmp.ratingsReviewsEnabled = true;
    },
    isActive: (cmp) => cmp.ratingsReviewsEnabled
  },
  {
    id: "listings-management",
    label: "Listings Management",
    group: "Reputation Management",
    keywords: "listings directory ratings reviews",
    focus: '[data-id="reputation-extras"]',
    select: (cmp) => enableReputationExtra(cmp, "listingsManagement"),
    isActive: (cmp) =>
      cmp.ratingsReviewsEnabled &&
      cmp.reputationManagementExtras.includes("listingsManagement")
  },
  {
    id: "local-pages",
    label: "Local Pages",
    group: "Reputation Management",
    keywords: "local pages seo landing ratings reviews",
    focus: '[data-id="reputation-extras"]',
    select: (cmp) => enableReputationExtra(cmp, "localPages"),
    isActive: (cmp) =>
      cmp.ratingsReviewsEnabled &&
      cmp.reputationManagementExtras.includes("localPages")
  },
  {
    id: "superorder",
    label: SUPERORDER_LABEL,
    group: "Reputation Management",
    keywords: "super order superorder online ordering ratings reviews",
    focus: '[data-id="superorder-toggle"]',
    select: (cmp) => {
      cmp.ratingsReviewsEnabled = true;
      cmp.superorderEnabled = true;
    },
    isActive: (cmp) => cmp.ratingsReviewsEnabled && cmp.superorderEnabled
  },
  {
    id: "ignite-ex",
    label: "Ignite EX",
    group: "Ignite Add-On",
    keywords: "ex employee experience engagement",
    focus: '[data-id="ignite-ex-items"]',
    select: (cmp) => {
      cmp.igniteExEnabled = true;
    },
    isActive: (cmp) => cmp.igniteExEnabled
  },
  igniteExSearchEntry("engagementOneConsultative", "long form annual engagement survey"),
  igniteExSearchEntry("engagementTwoConsultative", "long form annual engagement survey"),
  igniteExSearchEntry("pulse", "pulse survey", '[data-id="ignite-ex-pulse-quantity"]'),
  igniteExSearchEntry("onboard", "onboarding new hire"),
  igniteExSearchEntry("staggeredOnboard", "onboarding new hire staggered"),
  igniteExSearchEntry("exit", "exit survey leaver turnover attrition"),
  igniteExSearchEntry("alwaysOn", "always on continuous listening"),
  igniteExSearchEntry("agileAnalysesPair", "agile analyses analysis"),
  igniteExSearchEntry("performanceInsight", "performance insight"),
  igniteExSearchEntry("consultative", "consultative consulting"),
  {
    id: "ignite-communities",
    label: "Ignite Communities",
    group: "Ignite Add-On",
    keywords: "community communities panel insights members recruitment diy",
    focus: '[data-id="community-tier-combobox"]',
    select: (cmp) => {
      cmp.igniteCommunitiesEnabled = true;
    },
    isActive: (cmp) => cmp.igniteCommunitiesEnabled
  },
  {
    id: "ignite-digital",
    label: "Ignite Digital",
    group: "Ignite Add-On",
    keywords: "digital web website online",
    focus: '[data-id="ignite-digital-extras"]',
    select: (cmp) => {
      cmp.igniteDigitalEnabled = true;
    },
    isActive: (cmp) => cmp.igniteDigitalEnabled
  },
  {
    id: "mouseflow",
    label: IGNITE_DIGITAL_EXTRA_LABELS.mouseflowConfig,
    group: "Ignite Digital",
    keywords: "mouseflow heatmap session replay digital web",
    focus: '[data-id="mouseflow-tier-radio-group"]',
    select: (cmp) => enableIgniteDigitalExtra(cmp, "mouseflowConfig"),
    isActive: (cmp) =>
      cmp.igniteDigitalEnabled &&
      cmp.igniteDigitalExtras.includes("mouseflowConfig")
  },
  {
    id: "contact-us",
    label: IGNITE_DIGITAL_EXTRA_LABELS.contactUs,
    group: "Ignite Digital",
    keywords: "contact us inform form digital web",
    focus: '[data-id="ignite-digital-extras"]',
    select: (cmp) => enableIgniteDigitalExtra(cmp, "contactUs"),
    isActive: (cmp) =>
      cmp.igniteDigitalEnabled && cmp.igniteDigitalExtras.includes("contactUs")
  },
  {
    id: "sms-survey-invite",
    label: "SMS Survey Invite",
    group: "Ignite Add-On",
    keywords: "sms text message texting invites invitation",
    focus: '[data-id="sms-survey-invites-input"]',
    select: (cmp) => {
      cmp.smsSurveyInviteEnabled = true;
    },
    isActive: (cmp) => cmp.smsSurveyInviteEnabled
  },
  {
    id: "case-premium",
    label: "Case Premium",
    group: "Ignite Add-On",
    keywords: "case management cases ticket",
    focus: '[data-id="case-management-toggle"]',
    select: (cmp) => {
      cmp.caseManagementEnabled = true;
    },
    isActive: (cmp) => cmp.caseManagementEnabled
  },
  {
    id: "setup-fee",
    label: "Setup Fee",
    group: "Ignite Add-On",
    keywords: "setup set up implementation onboarding one-time",
    focus: '[data-id="setup-fee-toggle"]',
    select: (cmp) => {
      cmp.setupFeeEnabled = true;
    },
    isActive: (cmp) => cmp.setupFeeEnabled
  },
  {
    id: "discount",
    label: "Discount",
    group: "Quote",
    keywords: "discount percent off price reduction",
    focus: '[data-id="discount-input"]'
  }
];

function searchHaystack(entry) {
  return `${entry.label} ${entry.group} ${entry.keywords || ""}`.toLowerCase();
}

// Every word typed must appear somewhere in the entry; entries whose label starts with the
// query rank first, then entries whose label contains it, then keyword-only matches.
function findSearchMatches(query) {
  const normalized = (query || "").trim().toLowerCase();
  if (!normalized) {
    return [];
  }
  const words = normalized.split(/\s+/);
  const rank = (entry) => {
    const label = entry.label.toLowerCase();
    if (label.startsWith(normalized)) {
      return 0;
    }
    if (label.includes(normalized)) {
      return 1;
    }
    return 2;
  };
  return SEARCH_CATALOG.filter((entry) => {
    const haystack = searchHaystack(entry);
    return words.every((word) => haystack.includes(word));
  })
    .map((entry, index) => ({ entry, index, rank: rank(entry) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, SEARCH_RESULT_LIMIT)
    .map(({ entry }) => entry);
}

export default class PricingTool extends LightningElement {
  @api recordId;

  locations = 0;
  serviceTier = "Foundational";
  termMonths = "36";
  opportunityType = "";
  // GRR Baseline - on a Renewal, the synced product total is forced to this amount.
  precedingAmount = null;
  // Only meaningful when the Opportunity Type is Expansion (see includeBasePackageInQuote) -
  // ignored otherwise, since every other Opportunity Type always includes the base package.
  includeBasePackage = true;

  // Ignite Platform is now the fixed, always-included base package - purely a reference list,
  // never selected/deselected by the rep.
  ignitePlatformItems = [
    "Performance Dashboard",
    "Location Survey",
    "Case Management",
    "Knowledge Agent"
  ];

  additionalLanguages = 0;
  additionalSurveys = 0;
  additionalSurveyRevisions = 0;
  additionalIntegrations = 0;
  additionalBrands = 0;
  additionalPerformance = 0;
  additionalAgile = 0;
  additionalConsultative = 0;
  additionalSurveyTypes = [];

  agentTrackEnabled = false;
  agentTrackVariant = "none";
  agentCountBand = "0-60";

  ratingsReviewsEnabled = false;
  ratingsReviewsTier = "pro";
  reputationManagementExtras = [];
  superorderEnabled = false;

  discountPercent = 0;

  igniteExEnabled = false;
  igniteExSelectedItems = [];
  igniteExPulseQuantity = 0;

  igniteCommunitiesEnabled = false;
  smsSurveyInviteEnabled = false;
  smsSurveyInviteMonthlyInvites = SMS_SURVEY_INVITE.includedMonthlyInvites;
  igniteDigitalEnabled = false;
  igniteDigitalExtras = [];
  mouseflowTier = "Essential";
  caseManagementEnabled = false;
  setupFeeEnabled = false;
  setupFeeDefaultApplied = false;
  prefillApplied = false;
  opportunityFieldsPrefillApplied = false;
  currencyCode = DEFAULT_CURRENCY_CODE;
  conversionRatesByIsoCode = {};

  communityTier = "DIY";
  communityMarkets = 1;
  communityMembersRecruited = COMMUNITY_RECRUITMENT_DEFAULTS.membersRecruited;
  communityCostPerAcquisition = COMMUNITY_RECRUITMENT_DEFAULTS.costPerAcquisition;
  communityTaggingBriefs = COMMUNITY_RECRUITMENT_DEFAULTS.taggingBriefs;
  communityIncentivePerBrief = COMMUNITY_RECRUITMENT_DEFAULTS.incentivePerBrief;
  communityDiyProjectsPerYear = COMMUNITY_DIY_INCENTIVE_DEFAULTS.projectsPerYear;
  communityDiyCostPerProject = COMMUNITY_DIY_INCENTIVE_DEFAULTS.costPerProject;
  communityAdditionalAgileProjects = 0;
  communityAdditionalConsultancyProjects = 0;
  communityAdditionalMarketRecruitmentFee = 0;
  communityAdditionalMarketIncentiveFee = 0;

  isSyncingProducts = false;

  searchTerm = "";
  searchActiveIndex = 0;
  // Selector of the control to scroll to once the selected product's section has rendered.
  pendingSearchFocus = null;

  managedListingManagementReferenceUsd = MANAGED_LISTING_MANAGEMENT_REFERENCE;

  @wire(getRecord, {
    recordId: "$recordId",
    fields: [
      OPPORTUNITY_TYPE_FIELD,
      TERM_LENGTH_FIELD,
      DISCOUNT_FIELD,
      NUMBER_OF_LOCATIONS_FIELD,
      CURRENCY_FIELD,
      PRECEDING_AMOUNT_FIELD
    ]
  })
  wiredOpportunity({ data }) {
    if (!data) {
      return;
    }

    this.opportunityType = getFieldValue(data, OPPORTUNITY_TYPE_FIELD) || "";
    this.precedingAmount = getFieldValue(data, PRECEDING_AMOUNT_FIELD);
    // Every amount in the tool is displayed in the Opportunity record currency. The engine
    // rates are not converted - they are the rate card in whatever currency the deal is
    // written in, matching the per-currency PricebookEntry rows the controller syncs to.
    this.currencyCode =
      getFieldValue(data, CURRENCY_FIELD) || DEFAULT_CURRENCY_CODE;

    if (!this.setupFeeDefaultApplied) {
      this.setupFeeDefaultApplied = true;
      this.setupFeeEnabled = this.opportunityType === NEW_LOGO_OPPORTUNITY_TYPE;
    }

    // Term, modeled discount, and locations aren't reliably recoverable from the synced
    // products themselves (see applyExistingConfiguration, which falls back to parsing
    // locations out of a line item's description for older syncs) - these plain fields are
    // where the last-used values actually live, written by handleAddProductsToOpportunity on
    // every sync, and take priority whenever present.
    if (!this.opportunityFieldsPrefillApplied) {
      const termLabel = getFieldValue(data, TERM_LENGTH_FIELD);
      const discountValue = getFieldValue(data, DISCOUNT_FIELD);
      const locationsValue = getFieldValue(data, NUMBER_OF_LOCATIONS_FIELD);
      if (termLabel || discountValue != null || locationsValue != null) {
        this.opportunityFieldsPrefillApplied = true;
        if (TERM_MONTHS_BY_LABEL[termLabel]) {
          this.termMonths = TERM_MONTHS_BY_LABEL[termLabel];
        }
        if (discountValue != null) {
          this.discountPercent = Math.min(
            Number(discountValue),
            MAX_DISCOUNT_PERCENT
          );
        }
        if (locationsValue != null) {
          this.locations = Number(locationsValue);
        }
      }
    }
  }

  // Pre-fills the Quote Builder from this Opportunity's existing SMG Price Book products, if
  // any, so a rep revisiting an Opportunity starts from its current configuration instead of a
  // blank quote. Guarded by prefillApplied so a later refresh (e.g. after this component's own
  // "Add Products" sync) doesn't clobber whatever the rep has since changed.
  // Live from Setup > Manage Currencies, so a rate change in Salesforce reaches the tool
  // without a redeploy.
  @wire(getCurrencyConversionRates)
  wiredCurrencyConversionRates({ data }) {
    if (data) {
      this.conversionRatesByIsoCode = data;
    }
  }

  @wire(getExistingLineItems, { opportunityId: "$recordId" })
  wiredExistingLineItems({ data }) {
    if (data && !this.prefillApplied) {
      this.prefillApplied = true;
      this.applyExistingConfiguration(data);
    }
  }

  get serviceTierOptions() {
    return SERVICE_TIERS.map((tier) => ({ label: tier, value: tier }));
  }

  get isExpansionOpportunity() {
    return this.opportunityType === EXPANSION_OPPORTUNITY_TYPE;
  }

  // On a Renewal the tool only tracks which products the customer has. The controller sets
  // the synced product total to the GRR Baseline (Preceding_Amount__c), whatever the tool
  // priced the products at - these tell the rep that before they sync.
  get isRenewalOpportunity() {
    return this.opportunityType === RENEWAL_OPPORTUNITY_TYPE;
  }

  get renewalPrecedingAmountMissing() {
    return this.isRenewalOpportunity && this.precedingAmount == null;
  }

  get renewalTotalMessage() {
    if (this.renewalPrecedingAmountMissing) {
      return "Renewal: products are tracked only, and the product total is set to the GRR Baseline. This Opportunity has no GRR Baseline yet - fill it in before adding products.";
    }
    return `Renewal: products are tracked only. When added, the product total is set to the GRR Baseline of ${this.formatCurrency(
      this.precedingAmount
    )}, split across the products in proportion to the prices below.`;
  }

  // False only when this is an Expansion Opportunity and the rep has explicitly unchecked the
  // base package - every other Opportunity Type always includes it.
  get includeBasePackageInQuote() {
    return !this.isExpansionOpportunity || this.includeBasePackage;
  }

  get termOptions() {
    return TERM_OPTIONS.map((term) => ({
      label: term.label,
      value: String(term.months)
    }));
  }

  // Term_Length__c stores the picklist label text, not the raw month count.
  get termLengthLabel() {
    const term = TERM_OPTIONS.find(
      (option) => String(option.months) === this.termMonths
    );
    return term ? term.label : "";
  }

  get communityTierOptions() {
    return COMMUNITY_TIERS.map((tier) => ({
      label: COMMUNITY_TIER_SPECS[tier].label,
      value: tier
    }));
  }

  get agentCountBandOptions() {
    return AGENT_COUNT_BANDS.map((band) => ({
      label: band.label,
      value: band.key
    }));
  }

  get agentCountRepresentative() {
    const band = AGENT_COUNT_BANDS.find((b) => b.key === this.agentCountBand);
    return band ? band.representativeCount : 0;
  }

  get ratingsReviewsTierOptions() {
    return RATINGS_REVIEWS_TIER_KEYS.map((key) => ({
      label: RATINGS_REVIEWS_TIER_LABELS[key],
      value: key
    }));
  }

  get reputationManagementExtraOptions() {
    return [
      { label: "Listings Management", value: "listingsManagement" },
      { label: "Local pages", value: "localPages" }
    ];
  }

  get igniteDigitalExtraOptions() {
    return IGNITE_DIGITAL_EXTRA_KEYS.map((key) => ({
      label: IGNITE_DIGITAL_EXTRA_LABELS[key],
      value: key
    }));
  }

  get igniteDigitalExtrasResult() {
    return this.toDealCurrency(
      computeIgniteDigitalExtras(this.igniteDigitalExtras, this.mouseflowTier)
    );
  }

  get mouseflowTierOptions() {
    return IGNITE_DIGITAL_MOUSEFLOW_TIERS.map((tier) => ({
      label: tier,
      value: tier
    }));
  }

  get mouseflowConfigSelected() {
    return this.igniteDigitalExtras.includes("mouseflowConfig");
  }

  get additionalSurveyTypeOptions() {
    return [
      { label: "Postship", value: "postship" },
      { label: "Close the Loop", value: "closeTheLoop" }
    ];
  }

  get igniteExItemOptions() {
    return IGNITE_EX_ITEM_KEYS.map((key) => ({
      label: IGNITE_EX_ITEM_LABELS[key],
      value: key
    }));
  }

  get igniteExPulseSelected() {
    return this.igniteExSelectedItems.includes("pulse");
  }

  get igniteExResult() {
    return this.toDealCurrency(
      computeIgniteEx({
        selectedItems: this.igniteExSelectedItems,
        locations: this.locations,
        pulseQuantity: this.igniteExPulseQuantity
      })
    );
  }

  get managedListingManagementReference() {
    return this.toDealCurrency(this.managedListingManagementReferenceUsd);
  }

  get communityTierSpec() {
    return COMMUNITY_TIER_SPECS[this.communityTier];
  }

  get communityQuote() {
    return this.toDealCurrency(
      computeCommunityQuote({
      tier: this.communityTier,
      numberOfMarkets: this.communityMarkets,
      membersRecruited: this.communityMembersRecruited,
      costPerAcquisition: this.communityCostPerAcquisition,
      taggingBriefs: this.communityTaggingBriefs,
      incentivePerBrief: this.communityIncentivePerBrief,
      diyProjectsPerYear: this.communityDiyProjectsPerYear,
      diyCostPerProject: this.communityDiyCostPerProject,
      additionalAgileProjects: this.communityAdditionalAgileProjects,
      additionalConsultancyProjects: this.communityAdditionalConsultancyProjects,
      additionalMarketRecruitmentFee:
        this.communityAdditionalMarketRecruitmentFee,
        additionalMarketIncentiveFee: this.communityAdditionalMarketIncentiveFee
      })
    );
  }

  get communityTierDiscountPercentDisplay() {
    return round2(this.communityTierSpec.tierDiscountPercent * 100);
  }

  get communityHasAdditionalMarkets() {
    return this.communityMarkets > 1;
  }

  get communityIncludedProjectsSummary() {
    const spec = this.communityTierSpec;
    return `${spec.includedAgileProjects} AGILE and ${spec.includedConsultancyProjects} CONSULTANCY projects included on this tier.`;
  }

  // The workbook Summary Quote line structure, rendered so a seller sees the same
  // breakdown that appears in the pricing summary they were sent.
  get communityQuoteLines() {
    const quote = this.communityQuote;
    const perMarketNote = this.communityHasAdditionalMarkets
      ? `${quote.markets} communities`
      : "Base community";
    const lines = [
      {
        key: "platform",
        label: "Platform Licence",
        detail: this.communityHasAdditionalMarkets
          ? `${perMarketNote} — each additional at 50% of the previous`
          : perMarketNote,
        amount: quote.platformFeeTotal
      },
      {
        key: "recruitment",
        label: "Recruitment & Tagging",
        detail: `${quote.membersRecruited} members recruited`,
        amount: quote.recruitmentAndTaggingTotal
      },
      {
        key: "incentives",
        label: "Incentives (DIY)",
        detail: `${quote.diyProjectsPerYear} DIY projects/year`,
        amount: quote.incentivesTotal
      },
      {
        key: "serviceLevel",
        label: "Servicing & Support — Service Level",
        detail: this.communityHasAdditionalMarkets
          ? `${perMarketNote} — each additional at 25% of the previous`
          : perMarketNote,
        amount: quote.serviceLevelTotal
      }
    ];
    if (quote.agileProjects > 0) {
      lines.push({
        key: "agile",
        label: "Servicing & Support — AGILE Projects",
        detail: `${quote.agileProjects} projects (${quote.includedAgileProjects} included)`,
        amount: quote.agileProjectsTotal
      });
    }
    if (quote.consultancyProjects > 0) {
      lines.push({
        key: "consultancy",
        label: "Servicing & Support — CONSULTANCY Projects",
        detail: `${quote.consultancyProjects} projects (${quote.includedConsultancyProjects} included)`,
        amount: quote.consultancyProjectsTotal
      });
    }
    if (quote.subscriptionTierDiscount > 0) {
      lines.push({
        key: "discount",
        label: "Subscription Tier Discount",
        detail: `${this.communityTierDiscountPercentDisplay}% — excludes recruitment & incentives`,
        amount: -quote.subscriptionTierDiscount
      });
    }
    return lines;
  }

  // Locations is only required when something actually priced per-location is in the quote -
  // normally that's always true (the base package), but an Expansion Opportunity can exclude
  // it and build a standalone-add-ons quote instead. The setup fee formula still degrades
  // gracefully to a flat $5,000 base at zero locations, so it's never a reason on its own.
  get locationsRequiredReasons() {
    const reasons = [];
    if (this.includeBasePackageInQuote) {
      reasons.push("the Ignite Platform base package");
    }
    if (this.ratingsReviewsEnabled) {
      reasons.push("Reputation Management");
    }
    if (
      this.igniteExEnabled &&
      this.igniteExSelectedItems.some(
        (key) =>
          key === "engagementOneConsultative" || key === "engagementTwoConsultative"
      )
    ) {
      reasons.push("Ignite EX's Long Form Annual Survey");
    }
    return reasons;
  }

  get locationsRequired() {
    return this.locationsRequiredReasons.length > 0;
  }

  get locationsMissing() {
    return this.locationsRequired && !(Number(this.locations) > 0);
  }

  get locationsRequiredMessage() {
    if (!this.locationsMissing) {
      return "";
    }
    return `Locations is required for: ${this.locationsRequiredReasons.join(", ")}.`;
  }

  get baseQuote() {
    return this.toDealCurrency(
      computeBaseQuote(this.serviceTier, this.locations, this.termMonths)
    );
  }

  get addOnsResult() {
    return this.toDealCurrency(
      computeAddOns(
      {
        additionalLanguages: this.additionalLanguages,
        additionalSurveys: this.additionalSurveys,
        additionalSurveyRevisions: this.additionalSurveyRevisions,
        additionalIntegrations: this.additionalIntegrations,
        additionalBrands: this.additionalBrands,
        additionalPerformance: this.additionalPerformance,
        additionalAgile: this.additionalAgile,
        additionalConsultative: this.additionalConsultative
        },
        this.locations
      )
    );
  }

  get selectedAddOnLines() {
    return this.addOnsResult.lines.filter((line) => line.quantity > 0);
  }

  get callCenterResult() {
    if (!this.agentTrackEnabled) {
      return { variant: "none", annualTotal: 0, perLocPerMonth: 0 };
    }
    return this.toDealCurrency(
      computeCallCenter(
        this.agentTrackVariant,
        this.agentCountRepresentative,
        this.locations
      )
    );
  }

  get ratingsReviewsResult() {
    if (!this.ratingsReviewsEnabled) {
      return null;
    }
    return this.toDealCurrency(
      computeRatingsReviews(this.ratingsReviewsTier, this.locations)
    );
  }

  get discountGuidance() {
    return getDiscountGuidance();
  }

  get setupFeeAmount() {
    return this.fromUsd(computeSetupFee(this.locations));
  }

  get caseManagementFee() {
    return CASE_MANAGEMENT_FEE;
  }

  get setupFeeLabel() {
    return `One-Time Setup Fee (${this.formatCurrency(this.setupFeeAmount)})`;
  }

  // Units of the Opportunity currency per one USD. The corporate currency is USD at 1.0, so
  // an unknown or not-yet-loaded code leaves prices unconverted rather than zeroing them.
  get conversionRate() {
    const rate = Number(this.conversionRatesByIsoCode?.[this.currencyCode]);
    return Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  get isConvertedFromUsd() {
    return this.conversionRate !== 1;
  }

  get conversionRateNote() {
    if (!this.isConvertedFromUsd) {
      return "";
    }
    return `Rates are held in USD and shown converted at ${this.conversionRate} ${this.currencyCode} per USD, the active Salesforce rate.`;
  }

  fromUsd(usdValue) {
    const amount = Number(usdValue);
    if (!Number.isFinite(amount)) {
      return usdValue;
    }
    return round2(amount * this.conversionRate);
  }

  toUsd(dealValue) {
    const amount = Number(dealValue);
    if (!Number.isFinite(amount)) {
      return 0;
    }
    return round2(amount / this.conversionRate);
  }

  // Converts every money field of a pricing-engine result into the Opportunity currency,
  // recursing through nested line arrays. Returns the value untouched when no conversion is
  // needed, so a USD Opportunity does no extra work.
  toDealCurrency(result) {
    if (result == null || !this.isConvertedFromUsd) {
      return result;
    }
    if (Array.isArray(result)) {
      return result.map((entry) => this.toDealCurrency(entry));
    }
    if (typeof result !== "object") {
      return result;
    }
    const converted = {};
    for (const [key, value] of Object.entries(result)) {
      if (MONEY_FIELDS.has(key) && typeof value === "number") {
        converted[key] = this.fromUsd(value);
      } else if (value !== null && typeof value === "object") {
        converted[key] = this.toDealCurrency(value);
      } else {
        converted[key] = value;
      }
    }
    return converted;
  }

  // Formats an amount that is already in the Opportunity currency.
  formatCurrency(value) {
    return formatCurrencyAmount(value, this.currencyCode);
  }

  // Formats a USD rate-card constant, converting it first.
  formatUsd(usdValue) {
    return formatCurrencyAmount(this.fromUsd(usdValue), this.currencyCode);
  }

  // Add-on rates are shown in the field label so a seller sees the price without adding the
  // line first. Built here rather than hard-coded in the template so they follow both the
  // rate card and the Opportunity's currency.
  get addOnLabels() {
    const money = (value) => this.formatUsd(value);
    return {
      additionalLanguages: `Add'l Languages (${money(
        ADD_ON_RATES.additionalLanguageSurveys
      )} survey + ${money(
        ADD_ON_RATES.additionalLanguageReports
      )} report per language)`,
      additionalSurveys: `Add'l Surveys (${money(
        ADD_ON_RATES.additionalSurveys
      )}/survey)`,
      additionalSurveyRevisions: `Add'l Survey Revisions (${money(
        ADD_ON_RATES.additionalSurveyRevisions
      )}/revision)`,
      additionalIntegrations: `Add'l Integrations (${money(
        ADD_ON_RATES.additionalIntegrations
      )}/integration)`,
      additionalBrands: `Add'l Brands (${money(ADD_ON_RATES.additionalBrands)}/brand)`,
      additionalPerformance: `Add'l Performance (${money(
        ADD_ON_RATES.additionalPerformance
      )}/unit)`,
      additionalAgile: `Add'l Agile (${money(ADD_ON_RATES.additionalAgile)}/unit)`,
      additionalConsultative: `Add'l Consultative (${money(
        ADD_ON_RATES.additionalConsultative
      )}/unit)`
    };
  }

  get casePremiumLabel() {
    return `Case Premium (${this.formatUsd(CASE_MANAGEMENT_FEE)} one-time)`;
  }

  get igniteDigitalPricingNote() {
    const money = (value) => this.formatUsd(value);
    return (
      `Mouseflow Config is priced by its own tier \u2014 ${money(
        IGNITE_DIGITAL_MOUSEFLOW_FEE_BY_TIER.Essential
      )} Essential / ${money(
        IGNITE_DIGITAL_MOUSEFLOW_FEE_BY_TIER.Advanced
      )} Advanced / ${money(
        IGNITE_DIGITAL_MOUSEFLOW_FEE_BY_TIER.Elite
      )} Elite \u2014 independent of the quote's Service Tier. ` +
      `Contact Us (Inform) is a flat ${money(IGNITE_DIGITAL_CONTACT_US_FEE)}/year.`
    );
  }

  // lightning-input's currency formatter always renders the viewer's locale currency and
  // takes no override, so these money fields carry no formatter and name the Opportunity
  // currency in the label instead.
  get smsSurveyInviteResult() {
    return this.toDealCurrency(
      computeSmsSurveyInvites(this.smsSurveyInviteMonthlyInvites)
    );
  }

  get smsSurveyInviteLabel() {
    return `SMS Survey Invite (${this.formatUsd(
      SMS_SURVEY_INVITE.baseMonthlyFee
    )}/mo for ${SMS_SURVEY_INVITE.includedMonthlyInvites.toLocaleString()} invites)`;
  }

  get smsSurveyInviteOverageNote() {
    return `The base fee covers the first ${SMS_SURVEY_INVITE.includedMonthlyInvites.toLocaleString()} invites each month. Go one invite over and a whole block of ${SMS_SURVEY_INVITE.overageBlockInvites.toLocaleString()} is added at ${this.formatUsd(
      SMS_SURVEY_INVITE.overageBlockMonthlyFee
    )}/month \u2014 blocks are never prorated, so a single extra invite costs the same as ${SMS_SURVEY_INVITE.overageBlockInvites.toLocaleString()}.`;
  }

  get smsSurveyInviteProductReviewMessage() {
    return `Volumes above ${SMS_SURVEY_INVITE.productReviewAboveMonthlyInvites.toLocaleString()} invites/month must be cleared with ${SMS_SURVEY_INVITE.productReviewContact} before quoting.`;
  }

  // Volume at which the next block fee is added - one invite past whatever the current
  // allowance covers (the included volume, or the top of the last block bought).
  get smsSurveyInviteNextChargeAt() {
    const result = this.smsSurveyInviteResult;
    return (
      SMS_SURVEY_INVITE.includedMonthlyInvites +
      result.overageBlocks * SMS_SURVEY_INVITE.overageBlockInvites +
      1
    );
  }

  // Tells the seller where they are against the next charge, in both directions: how much
  // headroom is left, and what crossing it costs.
  get smsSurveyInviteOverageSummary() {
    const result = this.smsSurveyInviteResult;
    const nextChargeAt = this.smsSurveyInviteNextChargeAt;
    const headroom = nextChargeAt - 1 - result.monthlyInvites;
    const blockFee = this.formatUsd(SMS_SURVEY_INVITE.overageBlockMonthlyFee);

    if (result.overageBlocks === 0) {
      return `Included volume, no overage. ${headroom.toLocaleString()} invites of headroom left \u2014 the first ${blockFee}/month is added at ${nextChargeAt.toLocaleString()} invites.`;
    }
    return `${result.overageBlocks} overage block${
      result.overageBlocks === 1 ? "" : "s"
    } at ${blockFee}/month each. ${headroom.toLocaleString()} invites of headroom left \u2014 the next ${blockFee}/month is added at ${nextChargeAt.toLocaleString()} invites.`;
  }

  // The charging thresholds laid out as a table, so a seller can see at a glance where each
  // step lands rather than inferring it from the volume they happen to have typed. Shows the
  // included band plus enough overage bands to cover the current volume and the next step.
  get smsSurveyInviteBands() {
    const result = this.smsSurveyInviteResult;
    const included = SMS_SURVEY_INVITE.includedMonthlyInvites;
    const blockSize = SMS_SURVEY_INVITE.overageBlockInvites;
    const blocksToShow = Math.max(3, result.overageBlocks + 1);

    const bands = [
      {
        key: "included",
        range: `Up to ${included.toLocaleString()}`,
        blocks: "Base fee only",
        monthly: this.fromUsd(SMS_SURVEY_INVITE.baseMonthlyFee),
        isActive: result.overageBlocks === 0
      }
    ];

    for (let block = 1; block <= blocksToShow; block += 1) {
      const from = included + (block - 1) * blockSize + 1;
      const to = included + block * blockSize;
      bands.push({
        key: `block-${block}`,
        range: `${from.toLocaleString()} \u2013 ${to.toLocaleString()}`,
        blocks: `+${block} block${block === 1 ? "" : "s"}`,
        monthly: this.fromUsd(
          SMS_SURVEY_INVITE.baseMonthlyFee +
            block * SMS_SURVEY_INVITE.overageBlockMonthlyFee
        ),
        isActive: result.overageBlocks === block
      });
    }

    return bands.map((band) => ({
      ...band,
      rowClass: band.isActive
        ? "slds-is-selected slds-text-title_bold"
        : ""
    }));
  }

  // The five free-text money fields are stored in USD, like every other rate, and shown and
  // entered in the Opportunity currency.
  get communityCostPerAcquisitionDisplay() {
    return this.fromUsd(this.communityCostPerAcquisition);
  }

  get communityIncentivePerBriefDisplay() {
    return this.fromUsd(this.communityIncentivePerBrief);
  }

  get communityDiyCostPerProjectDisplay() {
    return this.fromUsd(this.communityDiyCostPerProject);
  }

  get communityAdditionalMarketRecruitmentFeeDisplay() {
    return this.fromUsd(this.communityAdditionalMarketRecruitmentFee);
  }

  get communityAdditionalMarketIncentiveFeeDisplay() {
    return this.fromUsd(this.communityAdditionalMarketIncentiveFee);
  }

  get communityMoneyLabels() {
    const code = this.currencyCode;
    return {
      costPerAcquisition: `Cost per Acquisition (${code})`,
      incentivePerBrief: `Incentive per Brief (${code})`,
      diyCostPerProject: `Cost per DIY Project (${code})`,
      additionalMarketRecruitment: `Recruitment & Tagging (${code})`,
      additionalMarketIncentives: `Incentives (${code})`
    };
  }

  get communityTaggingNote() {
    return `Default is 2 briefs at ${this.formatUsd(
      COMMUNITY_RECRUITMENT_DEFAULTS.incentivePerBrief
    ).replace(/\u00a0/g, " ")} incentive. The tagging incentive is paid per member, per brief.`;
  }

  get communityAgileProjectRateLabel() {
    return `${this.formatUsd(COMMUNITY_AGILE_PROJECT_RATE)} each.`;
  }

  get communityConsultancyProjectRateLabel() {
    return `${this.formatUsd(COMMUNITY_CONSULTANCY_PROJECT_RATE)} each.`;
  }

  // The full list-price (pre-discount) recurring total across every product in the quote. The
  // base package's contribution is skipped for an Expansion Opportunity with it unchecked -
  // add-ons remain fully priceable on their own either way.
  get recurringListAnnual() {
    let total = this.addOnsResult.annualTotal;
    if (this.includeBasePackageInQuote) {
      total += this.baseQuote.totalAnnual;
    }
    if (this.agentTrackEnabled) {
      total += this.callCenterResult.annualTotal;
    }
    if (this.ratingsReviewsEnabled) {
      total += this.ratingsReviewsResult.annual;
    }
    if (this.igniteCommunitiesEnabled) {
      total += this.communityQuote.totalAnnual;
    }
    if (this.smsSurveyInviteEnabled) {
      total += this.smsSurveyInviteResult.annualTotal;
    }
    if (this.igniteDigitalEnabled) {
      total += this.igniteDigitalExtrasResult.annualTotal;
    }
    if (this.igniteExEnabled) {
      total += this.igniteExResult.annualTotal;
    }
    return round2(total);
  }

  get listAnnual() {
    return this.recurringListAnnual;
  }

  get listMonthly() {
    return Math.round(this.listAnnual / 12);
  }

  get listPricePerLocationPerMonth() {
    return this.locations > 0
      ? round2(this.listMonthly / this.locations)
      : 0;
  }

  get hasDiscount() {
    return Number(this.discountPercent) > 0;
  }

  get discountedAnnual() {
    return Math.round(
      this.listAnnual * (1 - Number(this.discountPercent) / 100)
    );
  }

  get discountedMonthly() {
    return Math.round(this.discountedAnnual / 12);
  }

  get discountedPerLocationPerMonth() {
    return this.locations > 0
      ? round2(this.discountedMonthly / this.locations)
      : 0;
  }

  get finalRatePerLocationPerMonth() {
    return this.hasDiscount
      ? this.discountedPerLocationPerMonth
      : this.listPricePerLocationPerMonth;
  }

  // The true "what's being added to this Opportunity" total - every line item that will
  // sync, not just the base subscription. Matches what Opportunity.Amount will roll up to.
  get superorderPriceIsTbd() {
    return SUPERORDER_ANNUAL_PRICE === null || SUPERORDER_ANNUAL_PRICE === undefined;
  }

  get superorderTbdMessage() {
    return `${SUPERORDER_LABEL} pricing is TBD. It is added to the Opportunity as a $0 line so it's tracked, and is not included in the quote total.`;
  }

  // isPriceTbd is display-only (summary table + PowerPoint), so it's added here rather than
  // on lineItemRequests, which is the payload sent to Apex.
  get lineItemsForDisplay() {
    return this.lineItemRequests.map((line) => ({
      ...line,
      isPriceTbd:
        line.productCode === SUPERORDER_PRODUCT_CODE && this.superorderPriceIsTbd,
      key: `${line.productCode}-${line.description}`,
      totalPrice: round2(
        (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0)
      )
    }));
  }

  get lineItemsGrandTotal() {
    return round2(
      this.lineItemsForDisplay.reduce((sum, line) => sum + line.totalPrice, 0)
    );
  }

  get recurringLineItemsTotal() {
    return round2(
      this.lineItemsForDisplay
        .filter((line) => !line.isOneTime)
        .reduce((sum, line) => sum + line.totalPrice, 0)
    );
  }

  get oneTimeLineItemsTotal() {
    return round2(
      this.lineItemsForDisplay
        .filter((line) => line.isOneTime)
        .reduce((sum, line) => sum + line.totalPrice, 0)
    );
  }

  get threeYearProjection() {
    return computeThreeYearProjection(this.recurringLineItemsTotal);
  }

  get addProductsDisabled() {
    return (
      this.isSyncingProducts ||
      !this.recordId ||
      this.locationsMissing ||
      this.renewalPrecedingAmountMissing ||
      this.lineItemRequests.length === 0
    );
  }

  // Exporting a slide doesn't touch the Opportunity, so unlike addProductsDisabled it needs
  // neither a recordId nor synced-products gating - only that there's something to show.
  get exportPowerPointDisabled() {
    return this.lineItemRequests.length === 0;
  }

  applyDiscount(annual) {
    return this.hasDiscount
      ? round2(annual * (1 - Number(this.discountPercent) / 100))
      : annual;
  }

  // Term and modeled discount aren't recoverable from the line items themselves - those are
  // pre-filled separately in wiredOpportunity, from the Term_Length__c/Discount__c fields that
  // handleAddProductsToOpportunity writes on every sync.
  applyExistingConfiguration(lineItems) {
    if (!lineItems || lineItems.length === 0) {
      return;
    }

    let recoveredLocations = null;
    let foundBasePackageLine = false;

    for (const line of lineItems) {
      const code = line.productCode;

      if (REVERSE_BASE_PACKAGE_PRODUCT_CODES[code]) {
        foundBasePackageLine = true;
        this.serviceTier = REVERSE_BASE_PACKAGE_PRODUCT_CODES[code];
        recoveredLocations =
          recoveredLocations ?? parseLocationsFromDescription(line.description);
        continue;
      }

      if (ADD_ON_STATE_FIELD_BY_PRODUCT_CODE[code]) {
        this[ADD_ON_STATE_FIELD_BY_PRODUCT_CODE[code]] =
          Number(line.quantity) || 0;
        if (code === "ADDON-SURVEY") {
          this.additionalSurveyTypes = parseIncludedExtrasFromDescription(
            line.description,
            REVERSE_ADDITIONAL_SURVEY_TYPE_LABELS
          );
        }
        continue;
      }

      if (REVERSE_AGENT_TRACK_PRODUCT_CODES[code]) {
        this.agentTrackEnabled = true;
        this.agentTrackVariant = REVERSE_AGENT_TRACK_PRODUCT_CODES[code];
        this.agentCountBand = parseAgentBandFromDescription(line.description);
        continue;
      }

      if (REVERSE_RATINGS_REVIEWS_PRODUCT_CODES[code]) {
        this.ratingsReviewsEnabled = true;
        this.ratingsReviewsTier = REVERSE_RATINGS_REVIEWS_PRODUCT_CODES[code];
        this.reputationManagementExtras = parseIncludedExtrasFromDescription(
          line.description,
          REVERSE_REPUTATION_EXTRA_LABELS
        );
        continue;
      }

      if (code === SUPERORDER_PRODUCT_CODE) {
        this.ratingsReviewsEnabled = true;
        this.superorderEnabled = true;
        continue;
      }

      if (REVERSE_IGNITE_EX_PRODUCT_CODES[code]) {
        this.igniteExEnabled = true;
        const lineKey = REVERSE_IGNITE_EX_PRODUCT_CODES[code];
        const itemKey = IGNITE_EX_ITEM_KEY_BY_LINE_KEY[lineKey];
        if (itemKey && !this.igniteExSelectedItems.includes(itemKey)) {
          this.igniteExSelectedItems = [...this.igniteExSelectedItems, itemKey];
        }
        if (itemKey === "pulse") {
          this.igniteExPulseQuantity = Number(line.quantity) || 0;
        }
        continue;
      }

      if (code === SMS_SURVEY_INVITE_PRODUCT_CODE) {
        this.smsSurveyInviteEnabled = true;
        const invites = parseSmsInvitesFromDescription(line.description);
        if (invites != null) {
          this.smsSurveyInviteMonthlyInvites = invites;
        }
        continue;
      }

      if (code === IGNITE_COMMUNITIES_PRODUCT_CODE) {
        this.igniteCommunitiesEnabled = true;
        const communityConfig = parseCommunityConfigurationFromDescription(
          line.description
        );
        if (communityConfig) {
          this.communityTier = communityConfig.tier;
          this.communityMarkets = communityConfig.markets;
          this.communityMembersRecruited = communityConfig.membersRecruited;
        }
        continue;
      }

      if (REVERSE_IGNITE_DIGITAL_EXTRA_PRODUCT_CODES[code]) {
        this.igniteDigitalEnabled = true;
        const extraKey = REVERSE_IGNITE_DIGITAL_EXTRA_PRODUCT_CODES[code];
        if (!this.igniteDigitalExtras.includes(extraKey)) {
          this.igniteDigitalExtras = [...this.igniteDigitalExtras, extraKey];
        }
        if (extraKey === "mouseflowConfig") {
          this.mouseflowTier = parseMouseflowTierFromDescription(
            line.description
          );
        }
        continue;
      }

      if (code === IGNITE_DIGITAL_PRODUCT_CODE) {
        this.igniteDigitalEnabled = true;
        continue;
      }

      if (code === CASE_MANAGEMENT_PRODUCT_CODE) {
        this.caseManagementEnabled = true;
        continue;
      }

      if (code === SETUP_FEE_PRODUCT_CODE) {
        this.setupFeeEnabled = true;
        continue;
      }
    }

    if (recoveredLocations !== null) {
      this.locations = recoveredLocations;
    }
    // Only meaningful on an Expansion Opportunity (see includeBasePackageInQuote) - if this
    // Opportunity's synced products never included a base package line, it was configured as
    // a standalone-add-ons quote, so the checkbox should come back unchecked too.
    this.includeBasePackage = foundBasePackageLine;

    this.dispatchEvent(
      new ShowToastEvent({
        title: "Loaded existing configuration",
        message:
          "Pre-filled from this Opportunity's current SMG Price Book products.",
        variant: "info"
      })
    );
  }

  buildAddOnLineItems(addOnLines) {
    return addOnLines
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        productCode: ADD_ON_PRODUCT_CODES[line.key],
        quantity: line.quantity,
        unitPrice: round2(this.applyDiscount(line.annualTotal) / line.quantity),
        description:
          line.key === "additionalSurveys"
            ? appendIncludedExtras(
                line.label,
                this.additionalSurveyTypes,
                ADDITIONAL_SURVEY_TYPE_LABELS
              )
            : line.label,
        isOneTime: false
      }));
  }

  buildCommonLineItems() {
    const lines = [];

    if (this.igniteExEnabled) {
      for (const line of this.igniteExResult.lines) {
        lines.push({
          productCode: IGNITE_EX_PRODUCT_CODES[line.key],
          quantity: line.quantity,
          unitPrice: this.applyDiscount(line.unitPrice),
          description: `Ignite EX — ${line.label}${
            line.isCustomPricing
              ? " (price TBD — custom, see deal desk)"
              : ""
          }`,
          isOneTime: line.isOneTime
        });
      }
    }

    if (this.igniteCommunitiesEnabled) {
      const quote = this.communityQuote;
      lines.push({
        productCode: IGNITE_COMMUNITIES_PRODUCT_CODE,
        quantity: 1,
        unitPrice: this.applyDiscount(quote.totalAnnual),
        description: `Ignite Communities — ${quote.label}, ${
          quote.markets
        } ${quote.markets === 1 ? "community" : "communities"}, ${
          quote.membersRecruited
        } members recruited`,
        isOneTime: false
      });
    }

    if (this.smsSurveyInviteEnabled) {
      const sms = this.smsSurveyInviteResult;
      lines.push({
        productCode: SMS_SURVEY_INVITE_PRODUCT_CODE,
        quantity: 1,
        unitPrice: this.applyDiscount(sms.annualTotal),
        description: `SMS Survey Invite \u2014 ${sms.monthlyInvites.toLocaleString()} invites/month`,
        isOneTime: false
      });
    }

    if (this.igniteDigitalEnabled) {
      for (const line of this.igniteDigitalExtrasResult.lines) {
        lines.push({
          productCode: IGNITE_DIGITAL_EXTRA_PRODUCT_CODES[line.key],
          quantity: line.quantity,
          unitPrice: this.applyDiscount(line.unitPrice),
          description: `Ignite Digital — ${line.label}`,
          isOneTime: false
        });
      }
    }

    if (this.caseManagementEnabled) {
      lines.push({
        productCode: CASE_MANAGEMENT_PRODUCT_CODE,
        quantity: 1,
        unitPrice: CASE_MANAGEMENT_FEE,
        description: "Case Premium",
        isOneTime: true
      });
    }

    if (this.setupFeeEnabled) {
      lines.push({
        productCode: SETUP_FEE_PRODUCT_CODE,
        quantity: 1,
        unitPrice: this.setupFeeAmount,
        description: "Setup fee",
        isOneTime: true
      });
    }

    return lines;
  }

  get lineItemRequests() {
    const lines = [];

    if (this.includeBasePackageInQuote) {
      lines.push({
        productCode: BASE_PACKAGE_PRODUCT_CODES[this.serviceTier],
        quantity: 1,
        unitPrice: this.applyDiscount(this.baseQuote.totalAnnual),
        description: `Ignite Platform (${this.serviceTier}) — ${this.locations} locations`,
        isOneTime: false
      });
    }
    lines.push(...this.buildAddOnLineItems(this.addOnsResult.lines));

    if (this.agentTrackEnabled && this.callCenterResult.annualTotal > 0) {
      lines.push({
        productCode: AGENT_TRACK_PRODUCT_CODES[this.agentTrackVariant],
        quantity: 1,
        unitPrice: this.applyDiscount(this.callCenterResult.annualTotal),
        description: `AgentTrack (${AGENT_TRACK_LABELS[this.agentTrackVariant]}) — ${this.agentCountBand} agents`,
        isOneTime: false
      });
    }

    if (this.ratingsReviewsEnabled) {
      lines.push({
        productCode: RATINGS_REVIEWS_PRODUCT_CODES[this.ratingsReviewsTier],
        quantity: 1,
        unitPrice: this.applyDiscount(this.ratingsReviewsResult.annual),
        description: appendIncludedExtras(
          `Reputation Management (${RATINGS_REVIEWS_TIER_LABELS[this.ratingsReviewsTier]}) — ${this.ratingsReviewsResult.bracket} locations`,
          this.reputationManagementExtras,
          REPUTATION_EXTRA_LABELS
        ),
        isOneTime: false
      });

      if (this.superorderEnabled) {
        lines.push({
          productCode: SUPERORDER_PRODUCT_CODE,
          quantity: 1,
          unitPrice: this.superorderPriceIsTbd
            ? 0
            : this.applyDiscount(this.fromUsd(SUPERORDER_ANNUAL_PRICE)),
          description: `Reputation Management — ${SUPERORDER_LABEL}${
            this.superorderPriceIsTbd ? " (Pricing TBD)" : ""
          }`,
          isOneTime: false
        });
      }
    }

    return [...lines, ...this.buildCommonLineItems()];
  }

  // ---- Product / feature search ----
  get searchResults() {
    return findSearchMatches(this.searchTerm).map((entry, index) => {
      const isActive = entry.isActive ? entry.isActive(this) : false;
      const isHighlighted = index === this.searchActiveIndex;
      return {
        id: entry.id,
        label: entry.label,
        group: entry.group,
        isActive,
        isHighlighted,
        ariaSelected: isHighlighted ? "true" : "false",
        optionClass:
          "slds-media slds-listbox__option slds-listbox__option_entity slds-listbox__option_has-meta" +
          (isHighlighted ? " slds-has-focus" : "")
      };
    });
  }

  get hasSearchResults() {
    return this.searchResults.length > 0;
  }

  get searchNoResults() {
    return Boolean(this.searchTerm.trim()) && !this.hasSearchResults;
  }

  handleSearchChange(event) {
    this.searchTerm = (event.detail && event.detail.value) || event.target.value || "";
    this.searchActiveIndex = 0;
  }

  handleSearchKeyDown(event) {
    const count = this.searchResults.length;
    switch (event.key) {
      case "ArrowDown":
        if (count) {
          event.preventDefault();
          this.searchActiveIndex = (this.searchActiveIndex + 1) % count;
        }
        break;
      case "ArrowUp":
        if (count) {
          event.preventDefault();
          this.searchActiveIndex = (this.searchActiveIndex - 1 + count) % count;
        }
        break;
      case "Enter":
        if (count) {
          event.preventDefault();
          this.selectSearchEntry(this.searchResults[this.searchActiveIndex].id);
        }
        break;
      case "Escape":
        this.searchTerm = "";
        this.searchActiveIndex = 0;
        break;
      default:
        break;
    }
  }

  handleSearchResultSelect(event) {
    this.selectSearchEntry(event.currentTarget.dataset.resultId);
  }

  selectSearchEntry(id) {
    const entry = SEARCH_CATALOG.find((candidate) => candidate.id === id);
    if (!entry) {
      return;
    }
    if (entry.select) {
      entry.select(this);
    }
    this.searchTerm = "";
    this.searchActiveIndex = 0;
    this.pendingSearchFocus = entry.focus;
  }

  // The selected product's section is only in the DOM after the re-render its state change
  // causes, so the scroll waits for renderedCallback rather than happening in the click.
  renderedCallback() {
    if (!this.pendingSearchFocus) {
      return;
    }
    const target = this.template.querySelector(this.pendingSearchFocus);
    this.pendingSearchFocus = null;
    if (!target) {
      return;
    }
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (typeof target.focus === "function") {
      target.focus();
    }
  }

  handleLocationsChange(event) {
    const value = Number(event.target.value);
    this.locations = Number.isFinite(value) && value > 0 ? value : 0;
  }

  handleServiceTierChange(event) {
    this.serviceTier = event.detail.value;
  }

  handleIncludeBasePackageToggle(event) {
    this.includeBasePackage = event.target.checked;
  }

  handleTermChange(event) {
    this.termMonths = event.detail.value;
  }

  handleIgniteExToggle(event) {
    this.igniteExEnabled = event.target.checked;
    if (!this.igniteExEnabled) {
      this.igniteExSelectedItems = [];
      this.igniteExPulseQuantity = 0;
    }
  }

  handleIgniteExItemsChange(event) {
    this.igniteExSelectedItems = event.detail.value;
    if (!this.igniteExSelectedItems.includes("pulse")) {
      this.igniteExPulseQuantity = 0;
    }
  }

  handleIgniteExPulseQuantityChange(event) {
    const value = Number(event.target.value);
    this.igniteExPulseQuantity =
      Number.isFinite(value) && value > 0 ? value : 0;
  }

  handleIgniteCommunitiesToggle(event) {
    this.igniteCommunitiesEnabled = event.target.checked;
  }

  handleSmsSurveyInviteToggle(event) {
    this.smsSurveyInviteEnabled = event.target.checked;
  }

  handleSmsSurveyInvitesChange(event) {
    const value = Number(event.target.value);
    this.smsSurveyInviteMonthlyInvites =
      Number.isFinite(value) && value > 0 ? value : 0;
  }

  handleCommunityTierChange(event) {
    this.communityTier = event.detail.value;
  }

  handleCommunityMarketsChange(event) {
    const value = Number(event.target.value);
    this.communityMarkets = Number.isFinite(value) && value > 0 ? value : 1;
  }

  handleCommunityMembersChange(event) {
    this.communityMembersRecruited = communityInputValue(
      event.target.value,
      COMMUNITY_RECRUITMENT_DEFAULTS.membersRecruited
    );
  }

  handleCommunityCostPerAcquisitionChange(event) {
    this.communityCostPerAcquisition = this.communityMoneyInput(
      event.target.value,
      COMMUNITY_RECRUITMENT_DEFAULTS.costPerAcquisition
    );
  }

  // Money typed into the calculator is in the Opportunity currency; store it in USD so the
  // engine, which is USD throughout, keeps receiving USD.
  communityMoneyInput(raw, usdFallback) {
    if (raw === "" || raw === null || raw === undefined) {
      return usdFallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      return usdFallback;
    }
    return this.toUsd(value);
  }

  handleCommunityTaggingBriefsChange(event) {
    this.communityTaggingBriefs = communityInputValue(
      event.target.value,
      COMMUNITY_RECRUITMENT_DEFAULTS.taggingBriefs
    );
  }

  handleCommunityIncentivePerBriefChange(event) {
    this.communityIncentivePerBrief = this.communityMoneyInput(
      event.target.value,
      COMMUNITY_RECRUITMENT_DEFAULTS.incentivePerBrief
    );
  }

  handleCommunityDiyProjectsChange(event) {
    this.communityDiyProjectsPerYear = communityInputValue(
      event.target.value,
      COMMUNITY_DIY_INCENTIVE_DEFAULTS.projectsPerYear
    );
  }

  handleCommunityDiyCostChange(event) {
    this.communityDiyCostPerProject = this.communityMoneyInput(
      event.target.value,
      COMMUNITY_DIY_INCENTIVE_DEFAULTS.costPerProject
    );
  }

  handleCommunityAgileChange(event) {
    const value = Number(event.target.value);
    this.communityAdditionalAgileProjects =
      Number.isFinite(value) && value > 0 ? value : 0;
  }

  handleCommunityConsultancyChange(event) {
    const value = Number(event.target.value);
    this.communityAdditionalConsultancyProjects =
      Number.isFinite(value) && value > 0 ? value : 0;
  }

  handleCommunityAdditionalMarketRecruitmentChange(event) {
    this.communityAdditionalMarketRecruitmentFee = this.communityMoneyInput(
      event.target.value,
      0
    );
  }

  handleCommunityAdditionalMarketIncentiveChange(event) {
    this.communityAdditionalMarketIncentiveFee = this.communityMoneyInput(
      event.target.value,
      0
    );
  }

  handleIgniteDigitalToggle(event) {
    this.igniteDigitalEnabled = event.target.checked;
    if (!this.igniteDigitalEnabled) {
      this.igniteDigitalExtras = [];
      this.mouseflowTier = "Essential";
    }
  }

  handleIgniteDigitalExtrasChange(event) {
    this.igniteDigitalExtras = event.detail.value;
    if (!this.igniteDigitalExtras.includes("mouseflowConfig")) {
      this.mouseflowTier = "Essential";
    }
  }

  handleMouseflowTierChange(event) {
    this.mouseflowTier = event.detail.value;
  }

  handleCaseManagementToggle(event) {
    this.caseManagementEnabled = event.target.checked;
  }

  handleSetupFeeToggle(event) {
    this.setupFeeEnabled = event.target.checked;
  }

  handleAddOnQtyChange(event) {
    const field = event.target.dataset.field;
    const value = Number(event.target.value);
    this[field] = Number.isFinite(value) && value > 0 ? value : 0;
    if (field === "additionalSurveys" && this.additionalSurveys === 0) {
      this.additionalSurveyTypes = [];
    }
  }

  handleAdditionalSurveyTypesChange(event) {
    this.additionalSurveyTypes = event.detail.value;
  }

  handleAgentTrackToggle(event) {
    this.agentTrackEnabled = event.target.checked;
    this.agentTrackVariant = this.agentTrackEnabled ? "web" : "none";
    if (!this.agentTrackEnabled) {
      this.agentCountBand = "0-60";
    }
  }

  handleAgentCountBandChange(event) {
    this.agentCountBand = event.detail.value;
  }

  handleRatingsReviewsToggle(event) {
    this.ratingsReviewsEnabled = event.target.checked;
    if (!this.ratingsReviewsEnabled) {
      this.reputationManagementExtras = [];
      this.superorderEnabled = false;
    }
  }

  handleSuperorderToggle(event) {
    this.superorderEnabled = event.target.checked;
  }

  handleRatingsReviewsTierChange(event) {
    this.ratingsReviewsTier = event.detail.value;
  }

  handleReputationManagementExtrasChange(event) {
    this.reputationManagementExtras = event.detail.value;
  }

  handleDiscountChange(event) {
    const value = Number(event.target.value);
    this.discountPercent =
      Number.isFinite(value) && value >= 0
        ? Math.min(value, MAX_DISCOUNT_PERCENT)
        : 0;
  }

  handleExportPowerPoint() {
    try {
      exportQuoteToPowerPoint({
        locations: this.locations,
        serviceTier: this.serviceTier,
        termLabel: this.termLengthLabel,
        discountPercent: this.discountPercent,
        lines: this.lineItemsForDisplay,
        recurringTotal: this.recurringLineItemsTotal,
        grandTotal: this.lineItemsGrandTotal,
        currencyCode: this.currencyCode,
        fileName: `SMG Pricing Quote - ${this.locations} locations.pptx`
      });
    } catch (error) {
      // A cross-realm error under Lightning Web Security can otherwise surface only as an
      // unhelpful "Script error." in the browser console with no message - catching it here,
      // inside the same module the throw happens in, still gives us the real Error object.
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Error exporting to PowerPoint",
          message: error?.message || String(error),
          variant: "error"
        })
      );
    }
  }

  async handleAddProductsToOpportunity() {
    if (this.locationsMissing) {
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Locations required",
          message: this.locationsRequiredMessage,
          variant: "error"
        })
      );
      return;
    }

    const lineItems = this.lineItemRequests;
    const unmapped = lineItems.find((line) => !line.productCode);
    if (unmapped) {
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Missing product mapping",
          message: `No product code is configured for this line: ${unmapped.description}`,
          variant: "error"
        })
      );
      return;
    }

    this.isSyncingProducts = true;
    try {
      const result = await syncLineItems({
        opportunityId: this.recordId,
        lineItemsJson: JSON.stringify(lineItems),
        ratePerLocation: this.finalRatePerLocationPerMonth,
        termLength: this.termLengthLabel,
        discountPercent: this.discountPercent,
        numberOfLocations: this.locations
      });
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Products added",
          message: result.matchedPrecedingAmount
            ? `${result.lineItemCount} line item(s) added to the Opportunity. Renewal product total set to the GRR Baseline of ${this.formatCurrency(
                result.totalAmount
              )}.`
            : `${result.lineItemCount} line item(s) added to the Opportunity.`,
          variant: "success"
        })
      );
      this.dispatchEvent(new RefreshEvent());
    } catch (error) {
      this.dispatchEvent(
        new ShowToastEvent({
          title: "Error adding products",
          message: error?.body?.message || error?.message || "Unknown error",
          variant: "error"
        })
      );
    } finally {
      this.isSyncingProducts = false;
    }
  }
}
