-- KEYS[1]: sorted-set rate-limit key
-- ARGV[1]: request limit
-- ARGV[2]: window length in seconds

local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local time = redis.call('TIME')
local now_ms = (tonumber(time[1]) * 1000) + math.floor(tonumber(time[2]) / 1000)
local cutoff = now_ms - (window * 1000)

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
local count = redis.call('ZCARD', KEYS[1])
local allowed = 0

if count < limit then
  local sequence_key = KEYS[1] .. ':sequence'
  local sequence = redis.call('INCR', sequence_key)
  local member = tostring(now_ms) .. '-' .. tostring(sequence)
  redis.call('ZADD', KEYS[1], now_ms, member)
  redis.call('EXPIRE', sequence_key, window * 2)
  count = count + 1
  allowed = 1
end

redis.call('EXPIRE', KEYS[1], window * 2)

local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local reset = window
if #oldest > 0 then
  reset = math.max(1, math.ceil((tonumber(oldest[2]) + (window * 1000) - now_ms) / 1000))
end

return { allowed, math.max(0, limit - count), reset }
