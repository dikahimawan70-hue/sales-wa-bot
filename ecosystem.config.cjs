module.exports = {
  apps: [{
    name: "sales-wa-bot",
    cwd: __dirname,
    script: "src/index.js",
    node_args: "--env-file=.env",
    exec_mode: "fork",
    instances: 1,
    autorestart: true,
    exp_backoff_restart_delay: 1000,
    max_memory_restart: "500M",
    time: true,
    env: {
      NODE_ENV: "production"
    }
  }]
};
