const fs = require("node:fs");
const path = require("node:path");

function createAlgorithm(luaFile) {
  const script = fs.readFileSync(
    path.join(__dirname, "..", "lua", luaFile),
    "utf8"
  );

  return async function check(redisClient, key, limit, windowSeconds) {
    if (!redisClient) {
      throw new TypeError("redisClient is required");
    }
    if (!key) {
      throw new TypeError("key is required");
    }
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError("limit must be a positive integer");
    }
    if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
      throw new RangeError("windowSeconds must be positive");
    }

    const result = await redisClient.eval(
      script,
      1,
      key,
      String(limit),
      String(windowSeconds)
    );

    return {
      allowed: Number(result[0]) === 1,
      remaining: Number(result[1]),
      resetInSeconds: Number(result[2]),
    };
  };
}

module.exports = createAlgorithm;
