const createAlgorithm = require("./createAlgorithm");

module.exports = {
  check: createAlgorithm("tokenBucket.lua"),
};
