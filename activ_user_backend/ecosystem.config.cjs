module.exports = {
  apps: [
    {
      name: "activ-financial-worker",
      script: "dist/worker.main.js",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      restart_delay: 5_000,
      kill_timeout: 40_000,
    },
  ],
};
