const { after, before, describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const fixedWindow = require("../../src/algorithms/fixedWindow");
const slidingWindow = require("../../src/algorithms/slidingWindow");
const tokenBucket = require("../../src/algorithms/tokenBucket");
const {
  createRedis,
  startRedis,
  stopRedis,
} = require("../helpers/redis");

let redis;

const wait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
const keyFor = (name) => `test:${name}:${crypto.randomUUID()}`;

before(async () => {
  await startRedis();
  redis = createRedis();
  await redis.connect();
});

after(async () => {
  if (redis) await redis.quit();
  await stopRedis();
});

describe("fixed window", () => {
  test("allows through the limit and rejects beyond it", async () => {
    const key = keyFor("fixed-limit");
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(await fixedWindow.check(redis, key, 3, 10));
    }

    assert.deepEqual(
      results.map(({ allowed }) => allowed),
      [true, true, true, false]
    );
    assert.equal(results[2].remaining, 0);
    assert.equal(results[3].remaining, 0);
  });

  test("resets after the fixed window changes", async () => {
    const key = keyFor("fixed-reset");
    let result = await fixedWindow.check(redis, key, 1, 1);
    assert.equal(result.allowed, true);

    for (let attempt = 0; attempt < 3 && result.allowed; attempt += 1) {
      result = await fixedWindow.check(redis, key, 1, 1);
    }

    assert.equal(result.allowed, false);
    await wait(result.resetInSeconds * 1000 + 100);
    assert.equal((await fixedWindow.check(redis, key, 1, 1)).allowed, true);
  });
});

describe("sliding window", () => {
  test("allows through the limit and rejects beyond it", async () => {
    const key = keyFor("sliding-limit");
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        slidingWindow.check(redis, key, 5, 10)
      )
    );

    assert.equal(results.filter(({ allowed }) => allowed).length, 5);
    assert.equal(results.filter(({ allowed }) => !allowed).length, 3);
  });

  test("admits requests after old entries leave the window", async () => {
    const key = keyFor("sliding-reset");
    assert.equal((await slidingWindow.check(redis, key, 1, 1)).allowed, true);
    assert.equal((await slidingWindow.check(redis, key, 1, 1)).allowed, false);
    await wait(1100);
    assert.equal((await slidingWindow.check(redis, key, 1, 1)).allowed, true);
  });
});

describe("token bucket", () => {
  test("allows through capacity and rejects an empty bucket", async () => {
    const key = keyFor("bucket-limit");
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(await tokenBucket.check(redis, key, 3, 10));
    }

    assert.deepEqual(
      results.map(({ allowed }) => allowed),
      [true, true, true, false]
    );
  });

  test("refills proportionally as time elapses", async () => {
    const key = keyFor("bucket-refill");
    await tokenBucket.check(redis, key, 2, 1);
    await tokenBucket.check(redis, key, 2, 1);
    assert.equal((await tokenBucket.check(redis, key, 2, 1)).allowed, false);
    await wait(600);
    assert.equal((await tokenBucket.check(redis, key, 2, 1)).allowed, true);
  });
});
