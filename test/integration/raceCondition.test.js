const { test } = require("node:test");
const assert = require("node:assert/strict");

const { getTierForKey } = require("../../src/config/tiers");

const baseUrl = process.env.INTEGRATION_BASE_URL || "http://127.0.0.1:8080";
const apiKey = process.env.INTEGRATION_API_KEY || "pro-key";
const burstSize = Number(process.env.INTEGRATION_BURST_SIZE || 500);

test(
  "a concurrent burst across all instances never exceeds the shared tier limit",
  { timeout: 30_000 },
  async () => {
    const tier = getTierForKey(apiKey);
    const responses = await Promise.all(
      Array.from({ length: burstSize }, () =>
        fetch(`${baseUrl}/ping`, {
          headers: { "x-api-key": apiKey },
        })
      )
    );

    const statuses = responses.map(({ status }) => status);
    const unexpected = statuses.filter(
      (status) => status !== 200 && status !== 429
    );
    const allowed = statuses.filter((status) => status === 200).length;

    assert.deepEqual(
      unexpected,
      [],
      `Expected only 200/429 responses, received: ${unexpected.join(", ")}`
    );
    assert.ok(
      allowed <= tier.limit,
      `Atomicity violation: ${allowed} requests were allowed; ` +
        `${tier.name} tier limit is ${tier.limit}`
    );

    console.log(
      `Burst results: allowed=${allowed}, blocked=${burstSize - allowed}, ` +
        `limit=${tier.limit}`
    );
  }
);
