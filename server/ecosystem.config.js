module.exports = {
  apps: [{
    name: 'azar-skip-server',
    cwd: '/root/azar/server',
    script: 'start.sh',
    interpreter: 'bash',
    autorestart: true,
    max_restarts: 10,
    restart_delay: 1000,
    watch: false,
    env: {
      PORT: 4050,
      NODE_ENV: 'production'
    }
  }]
};
