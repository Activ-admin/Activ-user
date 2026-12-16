module.exports = {
  rootDir: "../..",
  testRegex: "test/postgres/.*\\.integration\\.spec\\.ts$",
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }] },
  testEnvironment: "node",
  testTimeout: 60000,
};
