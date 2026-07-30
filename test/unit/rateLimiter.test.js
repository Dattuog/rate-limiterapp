const { after, before, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { createRateLimiter } = require("../../src/middleware/rateLimiter");
const {
  createRedis,
  startRedis,
  stopRedis,
} = require("../helpers/redis");

let redis;

before(async () => {
  await startRedis();
  redis = createRedis();
  await redis.connect();
});

after(async () => {
  if (redis) await redis.quit();
  await stopRedis();
});

function invoke(middleware, apiKey) {
  const headers = {};
  let statusCode = 200;
  let body;

  const req = {
    get: (name) => (name.toLowerCase() === "x-api-key" ? apiKey : undefined),
  };
  const res = {
    set(nameOrHeaders, value) {
      if (typeof nameOrHeaders === "string") {
        headers[nameOrHeaders.toLowerCase()] = String(value);
      } else {
        for (const [name, headerValue] of Object.entries(nameOrHeaders)) {
          headers[name.toLowerCase()] = String(headerValue);
        }
      }
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };

  return new Promise((resolve, reject) => {
    const next = (error) => {
      if (error) reject(error);
      else resolve({ body, headers, nextCalled: true, statusCode });
    };
    Promise.resolve(middleware(req, res, next))
      .then(() => {
        if (body !== undefined) {
          resolve({ body, headers, nextCalled: false, statusCode });
        }
      })
      .catch(reject);
  });
}

test("sets standard headers on an allowed request", async () => {
  const tier = {
    name: "test",
    limit: 2,
    windowSeconds: 60,
    algorithm: "fixedWindow",
  };
  const middleware = createRateLimiter({
    redisClient: redis,
    tierResolver: () => tier,
    keyPrefix: crypto.randomUUID(),
  });

  const result = await invoke(middleware, "header-key");
  assert.equal(result.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.headers["x-ratelimit-limit"], "2");
  assert.equal(result.headers["x-ratelimit-remaining"], "1");
  assert.ok(Number(result.headers["x-ratelimit-reset"]) > Date.now() / 1000);
});

test("returns 429 and Retry-After when the limit is exhausted", async () => {
  const tier = {
    name: "test",
    limit: 1,
    windowSeconds: 60,
    algorithm: "slidingWindow",
  };
  const middleware = createRateLimiter({
    redisClient: redis,
    tierResolver: () => tier,
    keyPrefix: crypto.randomUUID(),
  });

  await invoke(middleware, "blocked-key");
  const result = await invoke(middleware, "blocked-key");
  assert.equal(result.statusCode, 429);
  assert.equal(result.nextCalled, false);
  assert.equal(result.headers["x-ratelimit-remaining"], "0");
  assert.ok(Number(result.headers["retry-after"]) >= 1);
  assert.equal(result.body.error, "Rate limit exceeded");
});
