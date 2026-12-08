// Register the same handler chain on the canonical route and one explicit Milnor alias.
function registerMilnorGet(router, milnorAliases, path, alias, ...handlers) {
  router.get(path, ...handlers);
  milnorAliases?.get(alias, ...handlers);
}

module.exports = registerMilnorGet;
