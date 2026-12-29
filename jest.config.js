// Packages (or single files) Jest cannot load as published, so it converts them first; Node itself runs them as they are:
// some of cheerio's parts are ES modules only, and the database driver loads 'os' with import(), which Jest refuses.
const converted = ['css-what/', 'entities/', 'parse5/', 'parse5-htmlparser2-tree-adapter/', 'parse5-parser-stream/', 'mongodb/lib/runtime_adapters\\.js'];

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.ts'],
  setupFiles: ['<rootDir>/tests/helpers/testEnv.js'],
  transform: {
    // src is type-checked here and by `tsc`; tests pass plain strings where the database's types want enums, so they are only run
    '^.+\\.ts$': ['ts-jest', { diagnostics: { exclude: ['**/tests/**'] } }],
    [`node_modules/(${converted.join('|')}).*`]: ['ts-jest', { diagnostics: false, tsconfig: { allowJs: true, module: 'commonjs', target: 'es2022', isolatedModules: true, esModuleInterop: true } }],
  },
  transformIgnorePatterns: [`/node_modules/(?!(.*/node_modules/)?(${converted.join('|')}))`],
  forceExit: true,
  clearMocks: true
};
