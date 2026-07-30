const createAlgorithm = require("./createAlgorithm");

module.exports = {
  check: createAlgorithm("fixedWindow.lua"),
};
