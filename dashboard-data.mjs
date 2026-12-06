import { isVerifiedFinding } from "./action-scores.mjs";

export const hazards = [
  { id: "flood", label: "Flooding", pattern: /\b(?:flood(?:s|ing|waters)?|inundat(?:ion|ed|ing))\b/iu },
  { id: "water", label: "Drought and water scarcity", pattern: /\b(?:droughts?|water (?:scarcity|shortages?|stress|deficits?))\b/iu },
  { id: "heat", label: "Extreme heat", pattern: /\b(?:heat[ -]?waves?|extreme heat|heat stress|hot days|high temperatures)\b/iu },
  { id: "fire", label: "Wildfire", pattern: /\b(?:wildfires?|forest fires?|vegetation fires?|bushfires?)\b/iu },
  { id: "coast", label: "Coastal change", pattern: /\b(?:sea[ -]level ris(?:e|ing)|rising sea levels?|storm surges?|coastal (?:flood(?:ing|s)?|erosion|inundation))\b/iu },
  { id: "storms", label: "Storms and extremes", pattern: /\b(?:storms?|hail(?:storms?)?|cyclones?|strong winds?|heavy (?:rainfall|rains?)|extreme precipitation)\b/iu },
  { id: "land", label: "Slope and land hazards", pattern: /\b(?:landslides?|mudslides?|mudflows?|debris flows?|avalanches?|soil erosion|desertification)\b/iu },
  { id: "ice", label: "Snow and glacier change", pattern: /\b(?:glacier(?:s| melt| retreat)|glacial lake outburst(?: floods?)?|snowpack|reduced snow cover|permafrost)\b/iu },
];

const riskTypes = new Set(["Concern", "Projection"]);

export function buildDashboard(index) {
  const countries = index.countries.map(({ id, name, documents }) => ({ id, name,
    documents: documents.filter((d) => !d.localUpload).length, findingCount: 0, riskCount: 0,
    byDomain: new Map(), byHazard: new Map(),
  }));
  const byCountry = new Map(countries.map((country) => [country.id, country]));
  const domains = index.domains.map((id) => ({ id, findings: 0, countries: new Set() }));
  const byDomain = new Map(domains.map((domain) => [domain.id, domain]));
  const risks = [];
  let findings = 0;
  for (const entry of index.entries) {
    const { claim, document, country, domains: tags } = entry;
    if (document.localUpload || !isVerifiedFinding(claim)) continue;
    const row = byCountry.get(country.id);
    findings++;
    row.findingCount++;
    for (const tag of tags) {
      const domain = byDomain.get(tag);
      if (!domain) continue;
      domain.findings++;
      domain.countries.add(country.id);
      row.byDomain.set(tag, (row.byDomain.get(tag) ?? 0) + 1);
    }
    if (!riskTypes.has(claim.type)) continue;
    const matched = hazards.filter(({ pattern }) => pattern.test(claim.statement)).map(({ id }) => id);
    if (!matched.length) continue;
    risks.push({ entry, hazards: matched });
    row.riskCount++;
    for (const id of matched) row.byHazard.set(id, (row.byHazard.get(id) ?? 0) + 1);
  }
  return { countries, byCountry, domains, risks, findings };
}

export function filterRiskEvidence(dashboard, { country, hazard, type } = {}) {
  return dashboard.risks.filter(({ entry, hazards: matching }) => (!country || entry.country.id === country)
    && (!hazard || matching.includes(hazard)) && (!type || entry.claim.type === type));
}
