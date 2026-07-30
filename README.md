# Distributed Redis Rate Limiter

A distributed, multi-algorithm API rate limiter built with Node.js, Express,
Redis, Lua, nginx, and Docker Compose. It applies tier-specific limits by API
key, returns standard rate-limit headers, and preserves correctness when
requests are handled by multiple independent application instances.

## Table of contents

- [How the project works](#how-the-project-works)
- [Features](#features)
- [High-level system design](#high-level-system-design)
- [Request lifecycle](#request-lifecycle)
- [Rate-limiting algorithms](#rate-limiting-algorithms)
- [API-key tiers](#api-key-tiers)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [API reference](#api-reference)
- [Configuration](#configuration)
- [Testing](#testing)
- [Load testing](#load-testing)
- [Production considerations](#production-considerations)

## How the project works

Every request enters through nginx on port `8080`, where it is distributed in
round-robin order across three Express application instances. The selected
instance reads the `x-api-key` header, resolves that key to a subscription tier,
and chooses the tier's fixed-window, sliding-window, or token-bucket algorithm.
It then executes a single atomic Lua script in the shared Redis instance. The
script uses Redis server time, reads and updates the relevant rate-limit state,
applies expiry, and returns whether the request is allowed, how many requests
remain, and when the limit resets. Because all application instances use the
same Redis state and each decision is atomic, concurrent requests cannot bypass
the configured limit by reaching different Node processes. Allowed requests
continue to the route handler; rejected requests receive HTTP `429`, quota
headers, and a `Retry-After` value.

## Features

- Three Redis-backed algorithms: fixed window, sliding window, and token bucket
- Atomic decisions through self-contained Redis Lua scripts and `EVAL`
- Tier-specific limits for free, pro, and premium API keys
- Shared enforcement across three stateless Node.js instances
- nginx round-robin load balancing
- Standard quota and retry response headers
- Docker Compose environment containing all five services
- Real-Redis unit tests for algorithms and middleware
- A 500-request multi-instance concurrency test
- Autocannon throughput, latency-overhead, and policy-comparison modes
- Configurable Redis connection, ports, integration target, and load parameters

## High-level system design

```mermaid
flowchart LR
    C[API Client] -->|HTTP :8080| N[nginx Load Balancer]

    subgraph Application Layer
        N -->|Round robin| A1[Node API 1<br/>:7001]
        N -->|Round robin| A2[Node API 2<br/>:7002]
        N -->|Round robin| A3[Node API 3<br/>:7003]
    end

    subgraph Shared Rate-Limit State
        A1 -->|Atomic EVAL| R[(Redis :6379)]
        A2 -->|Atomic EVAL| R
        A3 -->|Atomic EVAL| R
    end

    A1 --> H[Express Route Handler]
    A2 --> H
    A3 --> H
```

### Main components

| Component | Responsibility |
|---|---|
| API client | Sends a request with an optional `x-api-key` header |
| nginx | Exposes port `8080` and distributes traffic across the API instances |
| Express instances | Resolve tiers, run middleware, set headers, and serve routes |
| Tier configuration | Maps API keys to limits, windows, and algorithms |
| JavaScript wrappers | Validate inputs and invoke the corresponding Lua script |
| Redis Lua scripts | Make each check-and-update operation atomic |
| Redis | Stores counters, sorted sets, and token-bucket state shared by all instances |

This design keeps the application layer stateless. More API instances can be
added behind nginx without creating independent in-memory quotas, because Redis
remains the single source of truth for rate-limit state.

## Request lifecycle

```mermaid
sequenceDiagram
    participant Client
    participant nginx
    participant API as Express instance
    participant Tier as Tier resolver
    participant Redis

    Client->>nginx: GET /ping + x-api-key
    nginx->>API: Forward request
    API->>Tier: Resolve API key
    Tier-->>API: limit, window, algorithm
    API->>Redis: EVAL algorithm Lua script
    Redis-->>API: allowed, remaining, reset

    alt Request is allowed
        API-->>Client: 200 + X-RateLimit-* headers
    else Limit is exceeded
        API-->>Client: 429 + Retry-After + JSON error
    end
```

Redis server time is used inside every script, avoiding clock differences
between API containers. API keys are SHA-256 hashed before being included in
Redis keys, so raw credentials are not stored as Redis key names.

## Rate-limiting algorithms

### Fixed window

The fixed-window script increments a counter associated with the current
aligned time bucket. It is simple and memory-efficient, but traffic can be
bursty around the boundary between two windows.

Redis structure: string counter.

### Sliding window

The sliding-window script stores accepted request timestamps in a sorted set.
On every check, it removes entries older than the active window and counts the
remaining entries. This gives more precise rolling-window enforcement at the
cost of additional Redis memory.

Redis structure: sorted set (`ZSET`).

### Token bucket

The token-bucket script stores the available fractional tokens and the last
refill timestamp. Tokens refill proportionally to elapsed time. This algorithm
supports controlled bursts while maintaining an average request rate.

Redis structure: hash containing `tokens` and `last_refill_ts`.

### Why Lua is used

A multi-command implementation can race when two processes read the same
state before either writes its update. Each algorithm in this project performs
the complete decision in one Redis `EVAL`, including cleanup, calculation,
mutation, expiry, and result generation. Redis executes the script atomically,
so no `WATCH`, `MULTI`, or process-local lock is required.

All algorithm wrappers expose the same interface:

```js
await check(redisClient, key, limit, windowSeconds);

// {
//   allowed: true,
//   remaining: 19,
//   resetInSeconds: 42
// }
```

## API-key tiers

The repository includes an in-memory tier map for demonstration:

| API key | Tier | Algorithm | Limit | Window |
|---|---|---|---:|---:|
| Missing, unknown, or `free-key` | Free | Fixed window | 20 | 60 seconds |
| `pro-key` | Pro | Sliding window | 100 | 60 seconds |
| `premium-key` | Premium | Token bucket | 500 | 60 seconds |

The tier configuration lives in `src/config/tiers.js`. In production, replace
the in-memory map with a database or subscription service lookup, normally
fronted by a short-lived cache.

## Project structure

```text
.
├── src/
│   ├── algorithms/
│   │   ├── createAlgorithm.js
│   │   ├── fixedWindow.js
│   │   ├── slidingWindow.js
│   │   └── tokenBucket.js
│   ├── config/
│   │   └── tiers.js
│   ├── lua/
│   │   ├── fixedWindow.lua
│   │   ├── slidingWindow.lua
│   │   └── tokenBucket.lua
│   ├── middleware/
│   │   └── rateLimiter.js
│   └── server.js
├── test/
│   ├── helpers/
│   │   └── redis.js
│   ├── integration/
│   │   └── raceCondition.test.js
│   ├── load/
│   │   └── load-test.js
│   └── unit/
│       ├── algorithms.test.js
│       └── rateLimiter.test.js
├── .dockerignore
├── Dockerfile
├── docker-compose.yml
├── nginx.conf
├── package.json
└── README.md
```

## Getting started

### Prerequisites

- Docker Engine
- Docker Compose plugin
- Node.js 18 or newer for running tests and development commands locally

### Run the complete distributed stack

```bash
git clone <your-repository-url>
cd rate-limiterapp
docker compose up --build
```

Compose starts:

- one Redis container;
- three Node.js API containers;
- one nginx load-balancer container.

Once the services are ready, verify the cluster:

```bash
curl http://localhost:8080/health
curl -i -H "x-api-key: pro-key" http://localhost:8080/ping
```

Repeated health calls demonstrate nginx distribution because the response
contains the serving instance name:

```json
{
  "status": "healthy",
  "instance": "api1"
}
```

Stop the stack:

```bash
docker compose down
```

### Run directly for development

Install dependencies:

```bash
npm ci
```

Start Redis on port `6379`, then run:

```bash
npm start
```

The direct Node server listens on `http://localhost:7005` by default.

## API reference

| Method | Endpoint | Rate limited | Purpose |
|---|---|---|---|
| `GET` | `/health` | No | Health and serving-instance information |
| `GET` | `/ping` | Yes, tiered | Basic protected endpoint |
| `GET` | `/api/users` | Yes, tiered | Example protected API endpoint |
| `GET` | `/unlimited/ping` | No | Baseline endpoint for overhead testing |
| `GET` | `/global/ping` | Yes, global policy | Baseline for global-versus-tiered comparison |

### Allowed response

```http
HTTP/1.1 200 OK
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 99
X-RateLimit-Reset: 1785391200
Content-Type: application/json
```

```json
{
  "success": true,
  "message": "pong"
}
```

### Rejected response

```http
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1785391200
Retry-After: 38
Content-Type: application/json
```

```json
{
  "error": "Rate limit exceeded",
  "retryAfter": 38
}
```

The numeric values above illustrate the response format; actual limits,
remaining quota, reset timestamps, and retry delays are calculated at runtime.

## Configuration

### Application environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `7005` | Port used by a directly started API instance |
| `INSTANCE_NAME` | `local` | Instance name returned by `/health` |
| `REDIS_URL` | unset | Complete Redis connection URL |
| `REDIS_HOST` | `127.0.0.1` | Redis host when `REDIS_URL` is unset |
| `REDIS_PORT` | `6379` | Redis port when `REDIS_URL` is unset |
| `GLOBAL_RATE_LIMIT` | `10` | Limit used by `/global/ping` |
| `GLOBAL_RATE_WINDOW_SECONDS` | `60` | Window used by `/global/ping` |

`REDIS_URL` takes precedence over `REDIS_HOST` and `REDIS_PORT`.

## Testing

Install development dependencies before running tests:

```bash
npm ci
```

### Unit tests

The unit suite tests all three algorithms and the Express middleware against a
real Redis instance. It uses an existing Redis at `127.0.0.1:6380`, or starts a
local `redis-server` process when that executable is installed.

```bash
npm run test:unit
```

To select another test Redis:

```bash
TEST_REDIS_HOST=127.0.0.1 \
TEST_REDIS_PORT=6381 \
npm run test:unit
```

### Multi-instance correctness test

Start the Docker Compose stack, then run:

```bash
npm run test:integration
```

The test sends 500 concurrent requests through nginx with the same pro API key.
It fails with the actual and expected counts if the shared tier limit is
exceeded.

Optional integration settings:

```bash
INTEGRATION_BASE_URL=http://127.0.0.1:8080 \
INTEGRATION_API_KEY=pro-key \
INTEGRATION_BURST_SIZE=500 \
npm run test:integration
```

## Load testing

Load tests use Autocannon and always print measured total requests,
requests/second, average latency, 429 responses, and unexpected responses.

### Tiered benchmark

```bash
npm run test:load -- \
  --mode benchmark \
  --duration 10 \
  --connections 50 \
  --key premium-key
```

### Middleware overhead

This mode compares the rate-limited `/ping` endpoint with
`/unlimited/ping`. It uses rotating API keys to keep protected requests
allowed and prints the measured average-latency delta.

```bash
npm run test:load -- \
  --mode overhead \
  --duration 10 \
  --connections 50
```

### Global versus tiered policy

This mode sends the same one-key burst to `/global/ping` and `/ping`, then
prints the percentage change in blocked requests.

```bash
npm run test:load -- \
  --mode compare \
  --amount 500 \
  --connections 50
```

Supported load-test environment variables:

| Variable | Default |
|---|---|
| `LOAD_MODE` | `benchmark` |
| `LOAD_BASE_URL` | `http://127.0.0.1:8080` |
| `LOAD_DURATION` | `10` seconds |
| `LOAD_CONNECTIONS` | `50` |
| `LOAD_AMOUNT` | `500` |
| `LOAD_API_KEY` | `premium-key` |

### Benchmark results

Performance varies by hardware, Docker configuration, Redis placement, and
network conditions. Record only measurements produced in the target
environment.

| Date/environment | Mode | Total requests | Requests/sec | Avg latency | 429 count | Unexpected responses |
|---|---|---:|---:|---:|---:|---:|
| _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |

| Date/environment | Limited latency | Unlimited latency | Computed delta |
|---|---:|---:|---:|
| _TBD_ | _TBD_ | _TBD_ | _TBD_ |

## Production considerations

- Replace the in-memory API-key map with an authenticated database-backed
  subscription lookup.
- Decide explicitly whether Redis failures should fail open or fail closed.
  The demonstration middleware currently fails open to preserve availability.
- Protect Redis with authentication, TLS, private networking, and least
  privilege.
- Use Redis Cluster hash tags or another deliberate key strategy before
  moving the scripts to Redis Cluster.
- Add structured logs, metrics, tracing, and alerts for rejected requests and
  Redis errors.
- Apply nginx timeouts and connection limits appropriate to expected traffic.
- Avoid logging raw API keys and rotate compromised credentials.
- Use managed secrets rather than committing credentials to the repository.
- Configure persistence or replication if retaining limiter state through a
  Redis restart is required.

## License

This project is configured as MIT-licensed in `package.json`.
