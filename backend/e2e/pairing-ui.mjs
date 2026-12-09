// Run with Vite on port 5184. Uses isolated temporary accounts and removes them afterwards.
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { spawn } from 'node:child_process';
process.env.GOOGLE_APPLICATION_CREDENTIALS ||= '/home/ubuntu/.config/sidequester/aws-wif.json';
const app = initializeApp({ credential: applicationDefault(), projectId: 'sidequester-e6740' });
const auth = getAuth(app), db = getFirestore(app);
const suffix = crypto.randomUUID();
const uids = [`ui-a-${suffix}`, `ui-b-${suffix}`];
const pairRef = db.collection('pairs').doc();
try {
  for (const [index, uid] of uids.entries()) {
    await auth.createUser({ uid, displayName: `UI Tester ${index + 1}` });
    await db.doc(`users/${uid}`).set({ displayName: `UI Tester ${index + 1}`, photoURL: null, pairId: pairRef.id, fcmTokens: [] });
  }
  await pairRef.set({ members: uids, names: Object.fromEntries(uids.map((uid, i) => [uid, `UI Tester ${i + 1}`])), status: 'active', createdAt: new Date() });
  const tokens = await Promise.all(uids.map(uid => auth.createCustomToken(uid)));
  const child = spawn('python3', [new URL('./pairing-ui.py', import.meta.url).pathname], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end(JSON.stringify({ tokens, recovery: process.env.TEST_SYNC_RECOVERY === '1', url: process.env.UI_TEST_URL || 'http://localhost:5184', chromium: process.env.CHROMIUM_PATH || '/home/ubuntu/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell' }));
  const code = await new Promise(resolve => child.on('exit', resolve));
  if (code !== 0) process.exitCode = 1;
} finally {
  for (const mission of (await db.collection('missions').where('pairId', '==', pairRef.id).get()).docs) {
    for (const status of ['sent', 'started', 'done', 'declined']) await db.doc(`notifications/${mission.id}_${status}`).delete();
    await mission.ref.delete();
  }
  await pairRef.delete();
  for (const uid of uids) {
    await db.doc(`users/${uid}`).delete();
    await auth.deleteUser(uid);
  }
}
