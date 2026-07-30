const tiers = Object.freeze({
  free: Object.freeze({
    name: "free",
    limit: 20,
    windowSeconds: 60,
    algorithm: "fixedWindow",
  }),
  pro: Object.freeze({
    name: "pro",
    limit: 100,
    windowSeconds: 60,
    algorithm: "slidingWindow",
  }),
  premium: Object.freeze({
    name: "premium",
    limit: 500,
    windowSeconds: 60,
    algorithm: "tokenBucket",
  }),
});

// Replace this in-memory map with a cached database lookup in production.
const apiKeyTiers = new Map([
  ["free-key", "free"],
  ["pro-key", "pro"],
  ["premium-key", "premium"],
]);

function getTierForKey(apiKey = "anonymous") {
  const tierName = apiKeyTiers.get(apiKey) || "free";
  return tiers[tierName];
}

module.exports = { apiKeyTiers, getTierForKey, tiers };
