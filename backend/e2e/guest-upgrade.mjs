// Exercises real Firestore transactions with mocked verified identities; no Google OAuth tokens are needed.
import assert from 'node:assert/strict';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
process.env.GOOGLE_APPLICATION_CREDENTIALS ||= '/home/ubuntu/.config/sidequester/aws-wif.json';
const { handler } = await import('../index.mjs');
const auth = getAuth(), db = getFirestore();
const suffix = crypto.randomUUID(), guest = `upgrade-guest-${suffix}`, account = `upgrade-account-${suffix}`, sender = `upgrade-sender-${suffix}`;
const pair = db.collection('pairs').doc();
const missions = ['sent', 'done'].map(status => ({ ref: db.collection('missions').doc(), status }));
const invite = db.collection('invites').doc();
const verify = auth.verifyIdToken;
auth.verifyIdToken = async token => {
  if (token === 'guest') return { uid: guest, firebase: { sign_in_provider: 'anonymous' } };
  if (token === 'google') return { uid: account, firebase: { sign_in_provider: 'google.com' } };
  if (token === 'other') return { uid: account, firebase: { sign_in_provider: 'anonymous' } };
  throw new Error('invalid token');
};
const call = async (name, body) => {
  const r = await handler({ rawPath: `/api/${name}`, headers: { authorization: 'Bearer guest' }, body: JSON.stringify(body), requestContext: { http: { method: 'POST' } } });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
try {
  await db.doc(`users/${guest}`).set({ displayName: 'Guest Name', pairId: pair.id, fcmTokens: [] });
  await db.doc(`users/${account}`).set({ displayName: 'Old Account', pairId: 'another-pair', fcmTokens: [] });
  await pair.set({ members: [sender, guest], names: { [sender]: 'Sender', [guest]: 'Guest Name' }, status: 'active' });
  await invite.set({ usedBy: guest, pairId: pair.id, status: 'accepted' });
  for (const m of missions) await m.ref.set({ pairId: pair.id, fromUid: sender, toUid: guest, title: `Keep ${m.status}`, status: m.status, createdAt: new Date() });
  assert.equal((await call('upgradeGuest', { accountToken: 'invalid' })).status, 401);
  assert.equal((await call('upgradeGuest', { accountToken: 'other' })).status, 412);
  assert.equal((await call('upgradeGuest', { accountToken: 'google' })).status, 412);
  assert.equal((await db.doc(`users/${guest}`).get()).get('pairId'), pair.id);
  console.log('PASS invalid credentials and already-paired target leave guest access intact');
  await db.doc(`users/${account}`).update({ pairId: null });
  assert.equal((await call('upgradeGuest', { accountToken: 'google' })).status, 200);
  const result = (await pair.get()).data();
  assert.deepEqual(result.members, [sender, account]);
  assert.equal(result.names[account], 'Guest Name');
  assert.equal(result.names[guest], undefined);
  assert.equal((await db.doc(`users/${account}`).get()).get('pairId'), pair.id);
  assert.equal((await db.doc(`users/${guest}`).get()).get('pairId'), null);
  for (const m of missions) { const saved = await m.ref.get(); assert.equal(saved.get('toUid'), account); assert.equal(saved.get('status'), m.status); }
  assert.equal((await invite.get()).get('usedBy'), account);
  console.log('PASS existing-account upgrade preserves pair, name, invitations, and sent/completed missions');
} finally {
  auth.verifyIdToken = verify;
  for (const m of missions) await m.ref.delete();
  await invite.delete(); await pair.delete();
  await db.doc(`users/${guest}`).delete(); await db.doc(`users/${account}`).delete();
}
