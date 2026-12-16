const { spawn } = require("child_process");
const path = require("path");

const root = path.resolve(__dirname, "..");
const partnerRoot = path.resolve(
  root,
  "../../activ-partner-client/activ-backend",
);
const runner = path.join(partnerRoot, "scripts/run-postgres-integration.cjs");

const child = spawn(process.execPath, [runner], {
  cwd: partnerRoot,
  env: { ...process.env, ACTIV_USER_POSTGRES_TEST_ROOT: root },
  stdio: "inherit",
});
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
