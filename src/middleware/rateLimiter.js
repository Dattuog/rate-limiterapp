const crypto = require("node:crypto");
const fixedWindow = require("../algorithms/fixedWindow");
const slidingWindow = require("../algorithms/slidingWindow");
const tokenBucket = require("../algorithms/tokenBucket");
const { getTierForKey } = require("../config/tiers");

const algorithms = { fixedWindow, slidingWindow, tokenBucket };

function keyDigest(apiKey) {
  return crypto.createHash("sha256").update(apiKey).digest("hex");
}

function createRateLimiter({
  redisClient,
  tierResolver = getTierForKey,
  keyPrefix = "rate-limit",
  onError = (error) => console.error("Rate limiter error:", error.message),
} = {}) {
  if (!redisClient) {
    throw new TypeError("createRateLimiter requires a redisClient");
  }

  return async function rateLimiter(req, res, next) {
    const headerValue = req.get
      ? req.get("x-api-key")
      : req.headers && req.headers["x-api-key"];
    const apiKey =
      typeof headerValue === "string" && headerValue.trim()
        ? headerValue.trim()
        : "anonymous";
    const tier = await tierResolver(apiKey);
    const algorithm = tier && algorithms[tier.algorithm];

    if (!tier || !algorithm) {
      return next(
        new Error(`Invalid rate-limit tier or algorithm for API key`)
      );
    }

    try {
      const redisKey = [
        keyPrefix,
        tier.name,
        tier.algorithm,
        keyDigest(apiKey),
      ].join(":");
      const result = await algorithm.check(
        redisClient,
        redisKey,
        tier.limit,
        tier.windowSeconds
      );
      const resetAt = Math.ceil(Date.now() / 1000) + result.resetInSeconds;

      res.set({
        "X-RateLimit-Limit": String(tier.limit),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(resetAt),
      });

      if (!result.allowed) {
        res.set("Retry-After", String(result.resetInSeconds));
        return res.status(429).json({
          error: "Rate limit exceeded",
          retryAfter: result.resetInSeconds,
        });
      }

      return next();
    } catch (error) {
      onError(error);
      // Availability is preferred when Redis is unavailable. Applications that
      // require fail-closed behavior can supply an onError handler that alerts.
      return next();
    }
  };
}

module.exports = { algorithms, createRateLimiter };
