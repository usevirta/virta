// typescript-eslint does not support TypeScript 7 yet. Give the packages that load the
// compiler API a private TypeScript 6 build instead of the workspace TypeScript 7.
const consumers = new Set([
  "typescript-eslint",
  "ts-api-utils",
  "@typescript-eslint/eslint-plugin",
  "@typescript-eslint/parser",
  "@typescript-eslint/project-service",
  "@typescript-eslint/tsconfig-utils",
  "@typescript-eslint/type-utils",
  "@typescript-eslint/typescript-estree",
  "@typescript-eslint/utils",
]);

function readPackage(pkg) {
  if (consumers.has(pkg.name) && pkg.peerDependencies?.typescript) {
    delete pkg.peerDependencies.typescript;
    pkg.dependencies = { ...pkg.dependencies, typescript: "npm:@typescript/typescript6@^6.0.2" };
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
