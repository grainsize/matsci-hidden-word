const {readFileSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const workflow = readFileSync('.github/workflows/pages.yml', 'utf8');
const config = {VITE_MAC_ADMIN: 'true', VITE_GAME_COMMAND_URL: 'http://127.0.0.1:8788/command'};
for (const name of ['PROJECT_ID', 'API_KEY', 'AUTH_DOMAIN', 'APP_ID']) {
  const envName = 'VITE_FIREBASE_' + name;
  const value = workflow.match(new RegExp(` +${envName}: [^\\n]+\\|\\| '([^']+)'`))?.[1];
  if (!value) throw Error('Missing Firebase web setting: ' + envName);
  config[envName] = value;
}
const result = spawnSync('npm', ['run', 'build'], {env: {...process.env, ...config}, stdio: 'inherit'});
process.exit(result.status ?? 1);
