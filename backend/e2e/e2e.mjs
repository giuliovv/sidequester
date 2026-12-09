// Live end-to-end check of the Sidequester API with two temporary users (deleted afterwards). Needs the deploy service account to have
// roles/iam.serviceAccountTokenCreator on itself (to mint test sign-in tokens): run from this repo with  node backend/e2e/e2e.mjs
// (credentials: GOOGLE_APPLICATION_CREDENTIALS is set inside the script to the EC2 workload-identity file).
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
process.env.GOOGLE_APPLICATION_CREDENTIALS = '/home/ubuntu/.config/sidequester/aws-wif.json';
const app = initializeApp({ credential: applicationDefault(), projectId: 'sidequester-e6740' });
const auth = getAuth(app), db = getFirestore(app);
const KEY = 'AIzaSyALNBeq71tyLK-8rVit7Jpf3s-ntXdYnZ0', API = process.env.SIDEQUESTER_API_URL || 'https://sidequester.aws.giuliovaccari.it/api/', FS = 'https://firestore.googleapis.com/v1/projects/sidequester-e6740/databases/(default)/documents';
const suffix = crypto.randomUUID();
const uids = [`e2e-A-${suffix}`, `e2e-B-${suffix}`, `e2e-C-${suffix}`];
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, extra); };
async function idToken(uid) {
  const custom = await auth.createCustomToken(uid, { name: uid === uids[0] ? 'Alice Test' : 'Bob Test' });
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) });
  const j = await r.json(); if (!j.idToken) console.log('sign-in failed', JSON.stringify(j).slice(0, 200)); return j.idToken;
}
const call = async (name, token, body = {}) => { const r = await fetch(API + name, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
const str = v => ({ stringValue: v });
let pairId, missionId = 'e2e-mission-1';
try {
  const [ta, tb] = [await idToken(uids[0]), await idToken(uids[1])];
  check('got ID tokens', !!ta && !!tb);
  check('authenticated sync diagnostic accepted', (await call('reportSyncError', ta, { scope: 'incoming', code: 'permission-denied', version: 'e2e-test' })).status === 200);
  check('invalid diagnostic scope rejected', (await call('reportSyncError', ta, { scope: 'arbitrary', code: 'permission-denied', version: 'e2e-test' })).status === 400);
  check('sync diagnostic requires login', (await call('reportSyncError', null, { scope: 'incoming', code: 'permission-denied', version: 'e2e-test' })).status === 401);
  const tc = await idToken(uids[2]);
  let r = await call('createInvite', ta, { inviteeLabel: 'Bob', displayName: 'Alice Test' });
  const revokedCode = r.json.data?.code;
  check('other user cannot revoke invite', (await call('revokeInvite', tc, { code: revokedCode })).status === 409);
  check('creator revokes invite', (await call('revokeInvite', ta, { code: revokedCode })).status === 200);
  check('revoked invite cannot be accepted', (await call('acceptInvite', tb, { code: revokedCode, displayName: 'Bob' })).status === 412);
  r = await call('createInvite', ta, { inviteeLabel: 'Bob', displayName: 'Alice Test' });
  check('A creates invite', r.status === 200 && r.json.data.code, r.status); const code = r.json.data?.code;
  r = await call('previewInvite', null, { code }); check('preview (no login)', r.json.data?.creatorName === 'Alice Test' && r.json.data.status === 'pending');
  r = await call('acceptInvite', ta, { code, displayName: 'Alice Test' }); check('self-accept rejected', r.status === 412, r.json.error?.message);
  r = await call('acceptInvite', tb, { code, displayName: 'Bob Test' }); check('B accepts', r.status === 200, JSON.stringify(r.json)); pairId = r.json.data?.pairId;
  r = await call('acceptInvite', tb, { code, displayName: 'Bob Test' }); check('recipient retry is idempotent', r.status === 200 && r.json.data?.pairId === pairId);
  r = await call('acceptInvite', tc, { code, displayName: 'Other Test' }); check('invite cannot be used by someone else', r.status === 412);
  r = await call('createInvite', tb, { inviteeLabel: 'X', displayName: 'Bob Test' }); check('paired user cannot invite again', r.status === 412);
  // A sends a mission through Firestore with A's own token, so the security rules apply
  let w = await fetch(`${FS}/missions?documentId=${missionId}`, { method: 'POST', headers: { authorization: `Bearer ${ta}`, 'content-type': 'application/json' },
    body: JSON.stringify({ fields: { pairId: str(pairId), fromUid: str(uids[0]), toUid: str(uids[1]), title: str('Pick up oat milk'), status: str('sent'), createdAt: { timestampValue: new Date().toISOString() } } }) });
  check('A writes mission (rules)', w.ok, w.status);
  r = await call('notify', tb, { missionId }); check('B cannot announce A\'s new mission', r.status === 409);
  r = await call('notify', ta, { missionId }); check('A notify (sent)', r.status === 200 && r.json.data.sent === 0 && !r.json.data.duplicate, JSON.stringify(r.json));
  r = await call('notify', ta, { missionId }); check('second notify is a duplicate', r.json.data?.duplicate === true);
  w = await fetch(`${FS}/missions/${missionId}?updateMask.fieldPaths=status&updateMask.fieldPaths=startedAt`, { method: 'PATCH', headers: { authorization: `Bearer ${tb}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: { status: str('started'), startedAt: { timestampValue: new Date().toISOString() } } }) });
  check('B starts mission (rules)', w.ok, w.status);
  r = await call('notify', ta, { missionId }); check('A cannot announce B\'s progress', r.status === 409);
  r = await call('notify', tb, { missionId }); check('B notify (started)', r.status === 200 && !r.json.data.duplicate);
  w = await fetch(`${FS}/missions/${missionId}?updateMask.fieldPaths=status`, { method: 'PATCH', headers: { authorization: `Bearer ${ta}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: { status: str('done') } }) });
  check('sender cannot mark done (rules)', !w.ok, w.status);
  r = await call('renameSelf', tb, { displayName: 'Robert Test' }); check('B renames', r.status === 200);
  check('pair shows new name', (await db.doc(`pairs/${pairId}`).get()).get(`names.${uids[1]}`) === 'Robert Test');
  r = await call('endPair', ta); check('A ends pair', r.status === 200);
  check('both unpaired', !(await db.doc(`users/${uids[0]}`).get()).get('pairId') && !(await db.doc(`users/${uids[1]}`).get()).get('pairId'));
  check('no login = 401', (await call('endPair', null)).status === 401);
} finally {
  // clean up every trace of the test
  try {
    for (const s of ['sent', 'started', 'done']) await db.doc(`notifications/${missionId}_${s}`).delete().catch(() => {});
    await db.doc(`missions/${missionId}`).delete().catch(() => {});
    if (pairId) await db.doc(`pairs/${pairId}`).delete().catch(() => {});
    const inv = await db.collection('invites').where('createdBy', 'in', uids).get(); for (const d of inv.docs) await d.ref.delete();
    for (const u of uids) { await db.doc(`users/${u}`).delete().catch(() => {}); await auth.deleteUser(u).catch(() => {}); }
  } catch (e) { console.log('cleanup issue', e.message); }
}
console.log(results.every(Boolean) ? 'ALL PASSED' : 'SOME FAILED', results.filter(Boolean).length + '/' + results.length);
if (!results.every(Boolean)) process.exitCode = 1;
