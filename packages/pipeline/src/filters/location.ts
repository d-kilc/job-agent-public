import type { FilterResult, Job, SearchPreferences } from "@job-agent/core";
import { containsPhrase, foldText } from "../text.ts";

/**
 * Regions a remote posting may name, with the phrases that identify each. Countries and foreign
 * cities map onto these too (below). A posting that names none is "region unknown" and passes;
 * the scoring step reads the fine print.
 */
const REGION_ALIASES: Record<string, readonly string[]> = {
  US: [
    "us",
    "usa",
    "u s",
    "united states",
    "united states of america",
    "america",
    "north america",
    "americas",
  ],
  CA: ["canada", "canadian", "north america", "americas"],
  UK: ["uk", "united kingdom", "great britain", "britain"],
  EU: ["eu", "europe", "european", "emea"],
  APAC: ["apac", "asia", "asia pacific"],
  LATAM: ["latam", "latin america", "south america"],
  IN: ["india"],
  AU: ["australia", "anz", "new zealand"],
};

const US_STATES = [
  "alabama",
  "alaska",
  "arizona",
  "arkansas",
  "california",
  "colorado",
  "connecticut",
  "delaware",
  "florida",
  "georgia",
  "hawaii",
  "idaho",
  "illinois",
  "indiana",
  "iowa",
  "kansas",
  "kentucky",
  "louisiana",
  "maine",
  "maryland",
  "massachusetts",
  "michigan",
  "minnesota",
  "mississippi",
  "missouri",
  "montana",
  "nebraska",
  "nevada",
  "new hampshire",
  "new jersey",
  "new mexico",
  "new york",
  "north carolina",
  "north dakota",
  "ohio",
  "oklahoma",
  "oregon",
  "pennsylvania",
  "rhode island",
  "south carolina",
  "south dakota",
  "tennessee",
  "texas",
  "utah",
  "vermont",
  "virginia",
  "washington",
  "west virginia",
  "wisconsin",
  "wyoming",
];

/** Words in a location string that don't name a place: "Remote - US (Eastern time zones)". */
const LOCATION_NOISE = [
  "remote",
  "hybrid",
  "onsite",
  "on site",
  "in office",
  "anywhere",
  "nationwide",
  "wide",
  "time zone",
  "time zones",
  "timezone",
  "timezones",
  "eastern",
  "central",
  "mountain",
  "pacific",
  "based",
  "only",
  "or",
  "and",
  "the",
  "in",
  "within",
  "across",
  "all",
  "any",
];

/**
 * Phrases in a description that clearly say the role is remote, for postings whose ATS fields
 * and location strings don't say so. Deliberately strong: "remote teams" or "remote collaboration"
 * don't count.
 */
export const REMOTE_DESCRIPTION_PATTERNS: readonly RegExp[] = [
  /\b(?:fully|100%|completely|entirely)[- ]remote\b/i,
  /\bremote[- ]first\b/i,
  /\bwork from anywhere\b/i,
  /\bthis (?:role|position|job) (?:is|can be|may be|will be) (?:a )?(?:fully |100% )?remote\b/i,
  /\b(?:a |an )?remote (?:role|position|opportunity|job)\b/i,
  /\b(?:open to|available for|eligible for) remote\b/i,
  /\bremote (?:within|anywhere in|across) the (?:us|usa|u\.s\.|united states)\b/i,
];

/** Maps a preference value ("US", "United States", "eu") onto a region key, or keeps it as written. */
function regionKey(value: string): string {
  const upper = value.toUpperCase();
  if (upper in REGION_ALIASES) return upper;
  for (const [key, aliases] of Object.entries(REGION_ALIASES)) {
    if (aliases.some((alias) => containsPhrase(value, alias) && containsPhrase(alias, value))) {
      return key;
    }
  }
  return upper;
}

/**
 * Countries outside the region words above, by the region they belong to (D-033). A posting that
 * names only these is in that region, not "unknown": "Remote - France" is in the EU, so a US-only
 * search drops it instead of paying to score it.
 */
const COUNTRY_REGIONS: Record<string, readonly string[]> = {
  EU: [
    "france",
    "germany",
    "spain",
    "portugal",
    "italy",
    "netherlands",
    "the netherlands",
    "ireland",
    "belgium",
    "poland",
    "sweden",
    "denmark",
    "norway",
    "finland",
    "switzerland",
    "austria",
    "czech republic",
    "czechia",
    "romania",
    "greece",
    "hungary",
    "estonia",
    "lithuania",
    "latvia",
    "ukraine",
    "serbia",
    "croatia",
    "bulgaria",
    "luxembourg",
    "slovakia",
    "slovenia",
    "iceland",
  ],
  UK: ["england", "scotland", "wales", "northern ireland"],
  LATAM: [
    "mexico",
    "brazil",
    "argentina",
    "colombia",
    "chile",
    "peru",
    "uruguay",
    "costa rica",
    "ecuador",
    "guatemala",
    "panama",
    "dominican republic",
    "venezuela",
    "bolivia",
    "paraguay",
  ],
  APAC: [
    "japan",
    "singapore",
    "korea",
    "south korea",
    "china",
    "hong kong",
    "taiwan",
    "philippines",
    "vietnam",
    "indonesia",
    "malaysia",
    "thailand",
    "pakistan",
    "bangladesh",
    "sri lanka",
  ],
  MEA: [
    "israel",
    "united arab emirates",
    "uae",
    "saudi arabia",
    "qatar",
    "south africa",
    "nigeria",
    "kenya",
    "egypt",
    "turkey",
    "turkiye",
    "morocco",
    "ghana",
  ],
};

/**
 * Large non-US tech hubs, for postings that name only the city ("Dublin", "Madrid"). Names shared
 * with a notable US city (Paris, Melbourne, Vancouver, Cambridge, Birmingham, …) are here only
 * where the foreign one dominates job postings; a state after the city ("Dublin, CA") marks the
 * US one, and a location that also names the US passes anyway.
 */
const CITY_REGIONS: Record<string, readonly string[]> = {
  EU: [
    "paris",
    "lyon",
    "berlin",
    "munich",
    "hamburg",
    "frankfurt",
    "cologne",
    "amsterdam",
    "rotterdam",
    "dublin",
    "madrid",
    "barcelona",
    "valencia",
    "lisbon",
    "porto",
    "milan",
    "rome",
    "warsaw",
    "krakow",
    "wroclaw",
    "stockholm",
    "gothenburg",
    "copenhagen",
    "oslo",
    "helsinki",
    "zurich",
    "geneva",
    "vienna",
    "prague",
    "brno",
    "bucharest",
    "cluj",
    "budapest",
    "brussels",
    "tallinn",
    "vilnius",
    "riga",
    "kyiv",
    "kiev",
    "belgrade",
    "zagreb",
    "sofia",
    "athens",
  ],
  UK: ["london", "manchester", "edinburgh", "glasgow", "bristol", "belfast", "leeds"],
  CA: ["toronto", "montreal", "ottawa", "calgary", "edmonton", "waterloo", "kitchener", "quebec"],
  AU: [
    "sydney",
    "melbourne",
    "brisbane",
    "perth",
    "adelaide",
    "canberra",
    "auckland",
    "wellington",
  ],
  LATAM: [
    "mexico city",
    "ciudad de mexico",
    "guadalajara",
    "monterrey",
    "sao paulo",
    "rio de janeiro",
    "buenos aires",
    "bogota",
    "medellin",
    "santiago",
    "lima",
    "montevideo",
    "san jose costa rica",
  ],
  APAC: [
    "singapore",
    "tokyo",
    "osaka",
    "seoul",
    "shanghai",
    "beijing",
    "shenzhen",
    "taipei",
    "manila",
    "jakarta",
    "kuala lumpur",
    "bangkok",
    "ho chi minh",
    "hanoi",
  ],
  IN: [
    "bangalore",
    "bengaluru",
    "hyderabad",
    "pune",
    "mumbai",
    "delhi",
    "new delhi",
    "gurgaon",
    "gurugram",
    "noida",
    "chennai",
    "kolkata",
    "ahmedabad",
  ],
  MEA: [
    "tel aviv",
    "jerusalem",
    "haifa",
    "dubai",
    "abu dhabi",
    "riyadh",
    "doha",
    "cape town",
    "johannesburg",
    "lagos",
    "nairobi",
    "cairo",
    "istanbul",
  ],
};

const US_STATE_CODES = new Set([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "FL",
  "GA",
  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",
  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",
  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
  "DC",
]);

/** "São Paulo" → "Sao Paulo", so place names match without their accents. */
function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** "Dublin, CA" and "Austin, TX, US": a US state code right after the city. */
function namesUsStateCode(location: string): boolean {
  const code = /^[^,;]+,\s*([A-Z]{2})\b/.exec(location.trim())?.[1];
  return code !== undefined && US_STATE_CODES.has(code);
}

/** The region keys a location string names, e.g. "Remote - US" → {US}. Empty when it names none. */
export function regionsMentioned(location: string): Set<string> {
  const found = new Set<string>();
  const plain = stripAccents(location);
  for (const [key, aliases] of Object.entries(REGION_ALIASES)) {
    if (aliases.some((alias) => containsPhrase(plain, alias))) found.add(key);
  }
  if (US_STATES.some((state) => containsPhrase(plain, state)) || namesUsStateCode(plain)) {
    found.add("US");
  }
  for (const [key, countries] of Object.entries(COUNTRY_REGIONS)) {
    if (countries.some((country) => containsPhrase(plain, country))) found.add(key);
  }
  // A city decides only when nothing else placed the location: "Dublin, CA" is already US.
  if (found.size === 0) {
    for (const [key, cities] of Object.entries(CITY_REGIONS)) {
      if (cities.some((city) => containsPhrase(plain, city))) found.add(key);
    }
  }
  return found;
}

function stripWords(text: string, words: readonly string[]): string {
  let out = ` ${text} `;
  for (const word of [...words].sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(` ${word} `, " ").replaceAll(` ${word} `, " ");
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * True when the location names only a region, country or state (plus filler), not a specific
 * place: "United States", "Remote - US", "California" yes; "San Francisco, CA" no.
 */
export function isRegionOnly(location: string): boolean {
  const folded = foldText(location).replace(/\b(?:u s a|u s)\b/g, "us");
  const allAliases = [...Object.values(REGION_ALIASES), ...Object.values(COUNTRY_REGIONS)].flat();
  return (
    stripWords(foldText(stripAccents(folded)), [...allAliases, ...US_STATES, ...LOCATION_NOISE]) ===
    ""
  );
}

export function descriptionSaysRemote(text: string): boolean {
  return REMOTE_DESCRIPTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** "Chicago, IL" → "Chicago": the part a posting's location string would contain. */
function cityName(city: string): string {
  return city.split(",")[0]?.trim() ?? city;
}

function saysRemote(location: string): boolean {
  return containsPhrase(location, "remote");
}

/**
 * Location rule (docs/pipeline.md#deterministic-filters):
 * - A remote role (by type, by a location string, or by a clear phrase in the description) passes
 *   when remote work is wanted and the stated region, if any, is one of `remoteRegions`.
 * - A hybrid or on-site role passes when a location matches one of `cities`.
 * - An unknown workplace type passes when it names no location or only a region or country you
 *   accept; a specific place that isn't one of your cities, with nothing saying remote, fails.
 *   Most ATS postings don't state a workplace type, and an office city with no mention of remote
 *   is an office job.
 */
export function location(job: Job, preferences: SearchPreferences): FilterResult {
  const { remote, remoteRegions, cities } = preferences.locations;
  const pass: FilterResult = { rule: "location", passed: true, reason: null };
  const fail = (reason: string): FilterResult => ({ rule: "location", passed: false, reason });

  const where = job.locations.join("; ");
  const isRemote =
    job.workplaceType === "remote" ||
    (job.workplaceType !== "onsite" &&
      (job.locations.some(saysRemote) || descriptionSaysRemote(job.descriptionText)));
  const cityMatch = job.locations.some((loc) =>
    cities.some((city) => containsPhrase(loc, cityName(city))),
  );
  const mentioned = new Set(job.locations.flatMap((loc) => [...regionsMentioned(loc)]));
  const allowed = remoteRegions.map(regionKey);
  // A bare "Remote" next to a foreign office ("Remote; Toronto") doesn't limit the region.
  const unplacedRemote = job.locations.some(
    (loc) => saysRemote(loc) && regionsMentioned(loc).size === 0,
  );
  const regionOk =
    mentioned.size === 0 ||
    unplacedRemote ||
    allowed.length === 0 ||
    allowed.some((key) => mentioned.has(key));

  if (remote === "only" && !isRemote && job.workplaceType !== "unknown") {
    return fail(
      `${job.workplaceType} role in ${where || "an unstated location"}; you want remote only`,
    );
  }
  if (job.locations.length === 0) return pass;

  if (isRemote && remote !== "no") {
    if (regionOk || cityMatch) return pass;
    return fail(`remote role limited to "${where}", outside ${remoteRegions.join("/")}`);
  }

  if (cityMatch) return pass;
  if (isRemote) return fail(`remote role, but your preferences exclude remote work`);
  if (job.workplaceType === "unknown") {
    if (job.locations.every(isRegionOnly) && regionOk) return pass;
    return fail(`location "${where}" is not one of your cities and the posting doesn't say remote`);
  }
  const wanted = cities.length > 0 ? cities.join(", ") : "no cities configured";
  return fail(`${job.workplaceType} role in "${where}", not in your cities (${wanted})`);
}
