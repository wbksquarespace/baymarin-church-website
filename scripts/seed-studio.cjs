'use strict';

// Run only against the approved project with authenticated Application Default Credentials.
const firebaseRequire = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp } = firebaseRequire('firebase-admin/app');
const { getFirestore } = firebaseRequire('firebase-admin/firestore');
const { getAuth } = firebaseRequire('firebase-admin/auth');

async function main() {
  const [projectId, operatorAddress, publicUrl] = process.argv.slice(2);
  if (!projectId || !operatorAddress || !publicUrl) throw new Error('Usage: node scripts/seed-studio.cjs PROJECT_ID OPERATOR_EMAIL PUBLIC_URL');
  const local = projectId.startsWith('demo-');
  if (local && (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('Connect to the emulators for demo projects.');
  if (!local && (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST)) throw new Error('Remove emulator configuration before running an approved live setup.');
  const origin = new URL(publicUrl);
  if (!local && origin.protocol !== 'https:') throw new Error('Use an HTTPS public website URL.');
  initializeApp({ projectId });
  const account = await getAuth().getUserByEmail(operatorAddress);
  if (!account.emailVerified || account.disabled) throw new Error('Use an enabled, verified Firebase account for the initial BGM administrator.');
  const store = getFirestore();
  const tenant = store.doc('studio_tenants/baymarin');
  const operator = store.doc('studio_bgm/' + account.uid);
  await store.runTransaction(async transaction => {
    const [workspace, existing] = await Promise.all([transaction.get(tenant), transaction.get(operator)]);
    if (!workspace.exists) transaction.create(tenant, { active: true, name: 'BayMarin', publicUrl: origin.origin });
    if (!existing.exists) transaction.create(operator, { active: true, createdAt: new Date().toISOString() });
  });
  console.log('Studio tenant and initial operator are provisioned.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
