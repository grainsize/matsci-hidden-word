const {initializeApp, applicationDefault} = require('../functions/node_modules/firebase-admin/app');
const {getAuth} = require('../functions/node_modules/firebase-admin/auth');

async function run(projectId, uid) {
  if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId || '') || !uid) {
    throw new Error('Usage: node scripts/grant-admin.cjs <project-id> <Firebase Auth UID>');
  }
  const auth = getAuth(initializeApp({projectId, credential: applicationDefault()}));
  const user = await auth.getUser(uid);
  if (!user.email || !user.providerData.some(provider => provider.providerId === 'password')) {
    throw new Error('The target user must have an Email/Password provider.');
  }
  await auth.setCustomUserClaims(uid, {...user.customClaims, admin: true});
  console.log(`Professor role granted in ${projectId} for UID ${uid}.`);
}

run(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
