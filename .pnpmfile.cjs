// typescript-eslint ainda nao suporta TS 7 (sem API JS no compilador nativo).
// O lint usa TS 6.0 isolado; o build (tsc) continua em TS 7 na raiz.
const TS6 = 'npm:typescript@~6.0.3';
const LINT_PKGS = /^(typescript-eslint|@typescript-eslint\/.+|ts-api-utils)$/;

module.exports = {
  hooks: {
    readPackage(pkg) {
      if (LINT_PKGS.test(pkg.name) && pkg.peerDependencies?.typescript) {
        delete pkg.peerDependencies.typescript;
        pkg.dependencies = { ...pkg.dependencies, typescript: TS6 };
      }
      return pkg;
    },
  },
};
