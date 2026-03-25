const RATE_CACHE_TTL_MS = 60 * 60 * 1000;
const rateCache = new Map();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return;
  }

  if (message.type === "FETCH_CHAOS_RATES") {
    void fetchChaosRates(message.league)
      .then((rates) => {
        sendResponse({
          ok: true,
          data: rates
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error && error.message ? error.message : "Failed to fetch currency rates."
        });
      });

    return true;
  }
});

async function fetchChaosRates(league) {
  const safeLeague = typeof league === "string" ? league.trim() : "";
  if (!safeLeague) {
    throw new Error("Trade league was not detected.");
  }

  const now = Date.now();
  const cachedEntry = rateCache.get(safeLeague);

  if (cachedEntry && cachedEntry.expiresAt > now) {
    return cachedEntry.rates;
  }

  const response = await fetch(buildCurrencyOverviewUrl(safeLeague), {
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`poe.ninja returned ${response.status}.`);
  }

  const payload = await response.json();
  const rates = parseChaosRates(payload);

  if (!Object.keys(rates).length) {
    throw new Error("poe.ninja returned an empty currency payload.");
  }

  rateCache.set(safeLeague, {
    rates,
    expiresAt: now + RATE_CACHE_TTL_MS
  });

  return rates;
}

function buildCurrencyOverviewUrl(league) {
  const encodedLeague = encodeURIComponent(league);
  return `https://poe.ninja/api/data/currencyoverview?type=Currency&league=${encodedLeague}`;
}

function parseChaosRates(payload) {
  const rates = {};
  const lines = Array.isArray(payload && payload.lines) ? payload.lines : [];

  lines.forEach((line) => {
    const currencyName = line && typeof line.currencyTypeName === "string" ? line.currencyTypeName : "";
    const chaosEquivalent = Number(line && line.chaosEquivalent);
    const currencySlug = slugify(currencyName);

    if (!currencySlug || !Number.isFinite(chaosEquivalent) || chaosEquivalent <= 0) {
      return;
    }

    rates[currencySlug] = chaosEquivalent;
  });

  rates["chaos-orb"] = 1;
  return rates;
}

function slugify(value) {
  return typeof value === "string"
    ? value.toLowerCase().replace(/ /g, "-").replace(/[^-\w]/g, "")
    : "";
}
