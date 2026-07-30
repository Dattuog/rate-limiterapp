-- KEYS[1]: hash storing "tokens" and "last_refill_ts"
-- ARGV[1]: bucket capacity/request limit
-- ARGV[2]: seconds required to refill an empty bucket

local capacity = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local refill_rate = capacity / window
local time = redis.call('TIME')
local now = tonumber(time[1]) + (tonumber(time[2]) / 1000000)

local values = redis.call('HMGET', KEYS[1], 'tokens', 'last_refill_ts')
local tokens = tonumber(values[1])
local last_refill = tonumber(values[2])

if tokens == nil or last_refill == nil then
  tokens = capacity
  last_refill = now
else
  tokens = math.min(capacity, tokens + ((now - last_refill) * refill_rate))
end

local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end

redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'last_refill_ts', tostring(now))
redis.call('EXPIRE', KEYS[1], math.ceil(window * 2))

local reset = 0
if allowed == 0 then
  reset = math.max(1, math.ceil((1 - tokens) / refill_rate))
elseif tokens < capacity then
  reset = math.max(1, math.ceil((capacity - tokens) / refill_rate))
end

return { allowed, math.max(0, math.floor(tokens)), reset }
