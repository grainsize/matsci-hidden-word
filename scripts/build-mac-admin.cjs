const {readFileSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const workflow = readFileSync('.github/workflows/pages.yml', 'utf8');
const publicBuild = process.argv[2] === '--public';
const config = publicBuild ? {VITE_MAC_ADMIN: 'false'}
  : {VITE_MAC_ADMIN: 'true', VITE_GAME_COMMAND_URL: 'http://127.0.0.1:8788/command'};
const settings = ['PROJECT_ID', 'API_KEY', 'AUTH_DOMAIN', 'APP_ID'].map(name => 'VITE_FIREBASE_' + name);
if (publicBuild) settings.push('VITE_GAME_COMMAND_URL');
for (const envName of settings) {
  const value = workflow.match(new RegExp(` +${envName}: [^\\n]+\\|\\| '([^']+)'`))?.[1];
  if (!value) throw Error('Missing Firebase web setting: ' + envName);
  config[envName] = value;
}
const buildArgs = publicBuild ? process.argv.slice(3) : [];
const result = spawnSync('npm', ['run', 'build', ...(buildArgs.length ? ['--', ...buildArgs] : [])], {env: {...process.env, ...config}, stdio: 'inherit'});
process.exit(result.status ?? 1);
