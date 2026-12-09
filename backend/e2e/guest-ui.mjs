// Run ui-server.mjs first. Uses real anonymous Firebase Auth and isolated temporary documents.
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { spawn } from 'node:child_process';
process.env.GOOGLE_APPLICATION_CREDENTIALS ||= '/home/ubuntu/.config/sidequester/aws-wif.json';
const app = initializeApp({ credential: applicationDefault(), projectId: 'sidequester-e6740' });
const auth = getAuth(app), db = getFirestore(app);
const uid = `guest-ui-sender-${crypto.randomUUID()}`;
const cleanupUsers = new Set([uid]);
try {
  await auth.createUser({ uid, displayName: 'Sender Test' });
  const token = await auth.createCustomToken(uid);
  const child = spawn('python3', [new URL('./guest-ui.py', import.meta.url).pathname], { stdio: ['pipe', 'inherit', 'inherit'] });
  child.stdin.end(JSON.stringify({ token, url: 'http://localhost:5184', chromium: process.env.CHROMIUM_PATH || '/home/ubuntu/.cache/ms-playwright/chromium_headless_shell-1228/chrome-linux/headless_shell' }));
  if (await new Promise(resolve => child.on('exit', resolve)) !== 0) process.exitCode = 1;
} finally {
  for (const invite of (await db.collection('invites').where('createdBy', '==', uid).get()).docs) {
    if (invite.get('usedBy')) cleanupUsers.add(invite.get('usedBy'));
    const pairId = invite.get('pairId');
    if (pairId) {
      for (const mission of (await db.collection('missions').where('pairId', '==', pairId).get()).docs) {
        for (const status of ['sent','started','done','declined']) await db.doc(`notifications/${mission.id}_${status}`).delete();
        await mission.ref.delete();
      }
      await db.doc(`pairs/${pairId}`).delete();
    }
    await invite.ref.delete();
  }
  for (const userId of cleanupUsers) {
    await db.doc(`users/${userId}`).delete();
    await auth.deleteUser(userId).catch(() => {});
  }
}
