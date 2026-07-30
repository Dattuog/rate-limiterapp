const express = require("express");
const Redis = require("ioredis");
const { createRateLimiter } = require("./middleware/rateLimiter");

function createRedisClient() {
  const redisUrl = process.env.REDIS_URL;
  const options = {
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => Math.min(times * 100, 2000),
  };

  return redisUrl
    ? new Redis(redisUrl, options)
    : new Redis({
        host: process.env.REDIS_HOST || "127.0.0.1",
        port: Number(process.env.REDIS_PORT || 6379),
        ...options,
      });
}

function createApp({ redisClient = createRedisClient() } = {}) {
  const app = express();
  const limiter = createRateLimiter({ redisClient });
  const globalLimiter = createRateLimiter({
    redisClient,
    keyPrefix: "global-rate-limit",
    tierResolver: () => ({
      name: "global",
      limit: Number(process.env.GLOBAL_RATE_LIMIT || 10),
      windowSeconds: Number(process.env.GLOBAL_RATE_WINDOW_SECONDS || 60),
      algorithm: "fixedWindow",
    }),
  });

  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({
      status: "healthy",
      instance: process.env.INSTANCE_NAME || "local",
    });
  });

  app.get("/unlimited/ping", (_req, res) => {
    res.json({ success: true, message: "pong" });
  });

  app.get("/ping", limiter, (_req, res) => {
    res.json({ success: true, message: "pong" });
  });

  app.get("/global/ping", globalLimiter, (_req, res) => {
    res.json({ success: true, message: "pong" });
  });

  app.get("/api/users", limiter, (_req, res) => {
    res.json({
      users: [
        { id: 1, name: "John" },
        { id: 2, name: "Jane" },
      ],
    });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use((error, _req, res, _next) => {
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  });

  app.locals.redisClient = redisClient;
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 7005);
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`Rate limiter API listening on port ${port}`);
  });

  async function shutdown(signal) {
    console.log(`${signal} received, shutting down`);
    server.close(async () => {
      await app.locals.redisClient.quit();
      process.exit(0);
    });
  }

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

module.exports = { createApp, createRedisClient };
