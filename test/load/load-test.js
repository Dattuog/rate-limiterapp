const autocannon = require("autocannon");
const crypto = require("node:crypto");

function readArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) continue;
    const [rawName, inlineValue] = argument.slice(2).split("=", 2);
    const nextValue = argv[index + 1];
    if (inlineValue !== undefined) values[rawName] = inlineValue;
    else if (nextValue && !nextValue.startsWith("--")) {
      values[rawName] = nextValue;
      index += 1;
    } else values[rawName] = true;
  }
  return values;
}

const args = readArguments(process.argv.slice(2));
const mode = String(args.mode || process.env.LOAD_MODE || "benchmark");
const baseUrl = String(
  args.url || process.env.LOAD_BASE_URL || "http://127.0.0.1:8080"
).replace(/\/$/, "");
const duration = Number(args.duration || process.env.LOAD_DURATION || 10);
const connections = Number(
  args.connections || process.env.LOAD_CONNECTIONS || 50
);
const amount = Number(args.amount || process.env.LOAD_AMOUNT || 500);

function run(options) {
  return new Promise((resolve, reject) => {
    autocannon(options, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

function countStatus(result, statusCode) {
  return result.statusCodeStats[String(statusCode)]?.count || 0;
}

function printResult(label, result) {
  const blocked = countStatus(result, 429);
  const unexpected = Math.max(0, result.non2xx - blocked);

  console.log(`\n${label}`);
  console.log(`Total requests: ${result.requests.total}`);
  console.log(`Requests/sec: ${result.requests.average}`);
  console.log(`Average latency: ${result.latency.average} ms`);
  console.log(`2xx responses: ${result["2xx"]}`);
  console.log(`429 responses: ${blocked}`);
  console.log(`Unexpected non-2xx responses: ${unexpected}`);
}

function rotatingKeyRequest(path) {
  let sequence = 0;
  const prefix = `overhead-${crypto.randomUUID()}`;

  return {
    path,
    method: "GET",
    headers: {},
    setupRequest(request) {
      request.headers["x-api-key"] = `${prefix}-${sequence}`;
      sequence += 1;
      return request;
    },
  };
}

async function benchmark() {
  const result = await run({
    url: baseUrl,
    connections,
    duration,
    requests: [
      {
        path: "/ping",
        headers: {
          "x-api-key": String(args.key || process.env.LOAD_API_KEY || "premium-key"),
        },
      },
    ],
  });
  printResult("Tiered rate limiter", result);
}

async function overhead() {
  const limited = await run({
    url: baseUrl,
    connections,
    duration,
    requests: [rotatingKeyRequest("/ping")],
  });
  const unlimited = await run({
    url: baseUrl,
    connections,
    duration,
    requests: [{ path: "/unlimited/ping" }],
  });

  printResult("With rate limiter", limited);
  printResult("Without rate limiter", unlimited);
  const delta = limited.latency.average - unlimited.latency.average;
  console.log(`\nRate limiter average-latency delta: ${delta.toFixed(2)} ms`);
}

async function compare() {
  const apiKey = `compare-${crypto.randomUUID()}`;
  const common = {
    url: baseUrl,
    connections: Math.min(connections, amount),
    amount,
  };
  const globalResult = await run({
    ...common,
    requests: [
      { path: "/global/ping", headers: { "x-api-key": apiKey } },
    ],
  });
  const tieredResult = await run({
    ...common,
    requests: [{ path: "/ping", headers: { "x-api-key": apiKey } }],
  });

  printResult("Single global policy", globalResult);
  printResult("Tiered policy", tieredResult);

  const globalBlocked = countStatus(globalResult, 429);
  const tieredBlocked = countStatus(tieredResult, 429);
  const reduction =
    globalBlocked === 0
      ? 0
      : ((globalBlocked - tieredBlocked) / globalBlocked) * 100;
  console.log(
    `\nTiered-policy 429 reduction: ${reduction.toFixed(2)}% ` +
      `(${globalBlocked} → ${tieredBlocked})`
  );
}

async function main() {
  if (!Number.isFinite(connections) || connections <= 0) {
    throw new Error("--connections must be a positive number");
  }
  if (mode !== "compare" && (!Number.isFinite(duration) || duration <= 0)) {
    throw new Error("--duration must be a positive number");
  }
  if (mode === "compare" && (!Number.isInteger(amount) || amount <= 0)) {
    throw new Error("--amount must be a positive integer");
  }

  if (mode === "benchmark") await benchmark();
  else if (mode === "overhead") await overhead();
  else if (mode === "compare") await compare();
  else {
    throw new Error(
      `Unknown mode "${mode}". Use benchmark, overhead, or compare.`
    );
  }
}

main().catch((error) => {
  console.error(`Load test failed: ${error.message}`);
  process.exitCode = 1;
});
