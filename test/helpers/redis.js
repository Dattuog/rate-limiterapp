const { spawn, spawnSync } = require("node:child_process");
const net = require("node:net");
const Redis = require("ioredis");

const host = process.env.TEST_REDIS_HOST || "127.0.0.1";
const port = Number(process.env.TEST_REDIS_PORT || 6380);
let processHandle;

function canConnect() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(250);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForRedis() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await canConnect()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Redis did not become ready on ${host}:${port}`);
}

async function startRedis() {
  if (await canConnect()) return;

  const available =
    spawnSync("redis-server", ["--version"], { stdio: "ignore" }).status === 0;
  if (!available) {
    throw new Error(
      "A real Redis is required for Lua tests. Install redis-server or start " +
        `one and set TEST_REDIS_HOST/TEST_REDIS_PORT (expected ${host}:${port}).`
    );
  }

  processHandle = spawn(
    "redis-server",
    [
      "--bind",
      host,
      "--port",
      String(port),
      "--save",
      "",
      "--appendonly",
      "no",
    ],
    { stdio: "ignore" }
  );
  await waitForRedis();
}

function createRedis() {
  return new Redis({
    host,
    port,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
}

async function stopRedis() {
  if (!processHandle) return;
  processHandle.kill("SIGTERM");
  await new Promise((resolve) => {
    processHandle.once("exit", resolve);
    setTimeout(resolve, 1000);
  });
  processHandle = undefined;
}

module.exports = { createRedis, startRedis, stopRedis };
