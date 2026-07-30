-- KEYS[1]: base rate-limit key
-- ARGV[1]: request limit
-- ARGV[2]: window length in seconds

local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local now = tonumber(redis.call('TIME')[1])
local bucket = math.floor(now / window)
local key = KEYS[1] .. ':' .. bucket

local count = redis.call('INCR', key)
if count == 1 then
  redis.call('EXPIRE', key, window * 2)
end

local remaining = math.max(0, limit - count)
local reset = window - (now % window)

return { count <= limit and 1 or 0, remaining, reset }
