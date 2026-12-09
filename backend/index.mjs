// Sidequester API: the pairing/invite endpoints and push notifications, as one Lambda behind CloudFront (/api/*).
// Replaces the Firebase Cloud Functions so the Firebase project can stay on the free Spark plan. The browser sends its Firebase ID
// token as `Authorization: Bearer <token>`; every endpoint except previewInvite requires it.
import { randomBytes } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

// Server credentials come from workload identity federation (this Lambda's AWS role), so no key is stored anywhere.
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.LAMBDA_TASK_ROOT) process.env.GOOGLE_APPLICATION_CREDENTIALS = `${process.env.LAMBDA_TASK_ROOT}/wif.json`;
const app = initializeApp({ credential: applicationDefault(), projectId: 'sidequester-e6740' });
const db = getFirestore(app);
const SITE = 'https://sidequester.aws.giuliovaccari.it';

// NB: never answer 403 here: CloudFront's SPA error mapping turns origin 403s into index.html (200), which would hide the error.
export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const requireText = (value, max, field) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new ApiError(400, 'invalid-argument', `${field} is required (max ${max} characters).`);
  return value.trim();
};

const profile = (name, photoURL) => ({ displayName: name, photoURL: photoURL || null, pairId: null, fcmTokens: [] });
function requireAccount(auth) {
  if (auth.firebase?.sign_in_provider === 'anonymous') throw new ApiError(412, 'sign-in-required', 'Connect Google to send missions.');
}

async function createInvite(auth, data) {
  requireAccount(auth);
  const uid = auth.uid;
  const inviteeLabel = requireText(data?.inviteeLabel, 60, 'Invitee name');
  const displayName = requireText(data?.displayName || auth.name, 60, 'Your name');
  const code = randomBytes(24).toString('base64url');
  const ref = db.doc(`invites/${code}`);
  const userRef = db.doc(`users/${uid}`);
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(now.toMillis() + 48 * 60 * 60 * 1000);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (user.exists && user.get('pairId')) throw new ApiError(412, 'failed-precondition', 'You are already paired.');
    if (!user.exists) tx.create(userRef, profile(displayName, auth.picture));
    else tx.update(userRef, { displayName });
    tx.create(ref, { code, createdBy: uid, creatorName: displayName, inviteeLabel, status: 'pending', createdAt: now, expiresAt, usedBy: null });
  });
  return { code, expiresAt: expiresAt.toDate().toISOString() };
}

async function previewInvite(_auth, data) {
  const code = requireText(data?.code, 100, 'Invite code');
  const snap = await db.doc(`invites/${code}`).get();
  if (!snap.exists) throw new ApiError(404, 'not-found', 'Invite not found.');
  const invite = snap.data();
  const status = invite.status === 'pending' && invite.expiresAt.toMillis() <= Date.now() ? 'expired' : invite.status;
  return { creatorName: invite.creatorName, inviteeLabel: invite.inviteeLabel, status };
}

async function acceptInvite(auth, data) {
  const uid = auth.uid;
  const code = requireText(data?.code, 100, 'Invite code');
  const displayName = requireText(data?.displayName, 60, 'Your name');
  const inviteRef = db.doc(`invites/${code}`);
  const recipientRef = db.doc(`users/${uid}`);
  return db.runTransaction(async tx => {
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists) throw new ApiError(404, 'not-found', 'Invite not found.');
    const invite = inviteSnap.data();
    // A retry from the same recipient may follow a lost HTTP response.
    if (invite.status === 'accepted' && invite.usedBy === uid && invite.pairId) {
      const pair = await tx.get(db.doc(`pairs/${invite.pairId}`));
      if (pair.exists && pair.get('status') === 'active' && pair.get('members').includes(uid)) return { pairId: pair.id };
    }
    if (invite.status !== 'pending') throw new ApiError(412, 'failed-precondition', 'Invite is already used or revoked.');
    if (invite.expiresAt.toMillis() <= Date.now()) throw new ApiError(412, 'failed-precondition', 'Invite expired.');
    if (invite.createdBy === uid) throw new ApiError(412, 'failed-precondition', 'You cannot accept your own invite.');
    const creatorRef = db.doc(`users/${invite.createdBy}`);
    const [creator, recipient] = await Promise.all([tx.get(creatorRef), tx.get(recipientRef)]);
    if (!creator.exists) throw new ApiError(412, 'failed-precondition', 'Inviter is unavailable.');
    if (creator.get('pairId') || (recipient.exists && recipient.get('pairId'))) throw new ApiError(412, 'failed-precondition', 'One of you is already paired.');
    const pairRef = db.collection('pairs').doc();
    const names = { [invite.createdBy]: creator.get('displayName'), [uid]: displayName };
    tx.create(pairRef, { members: [invite.createdBy, uid], names, status: 'active', createdAt: FieldValue.serverTimestamp() });
    tx.update(creatorRef, { pairId: pairRef.id });
    if (recipient.exists) tx.update(recipientRef, { pairId: pairRef.id, displayName });
    else tx.create(recipientRef, { ...profile(displayName, auth.picture), pairId: pairRef.id });
    tx.update(inviteRef, { status: 'accepted', usedBy: uid, pairId: pairRef.id });
    return { pairId: pairRef.id };
  });
}

async function revokeInvite(auth, data) {
  const code = requireText(data?.code, 100, 'Invite code');
  await db.runTransaction(async tx => {
    const ref = db.doc(`invites/${code}`), invite = await tx.get(ref);
    if (!invite.exists || invite.get('createdBy') !== auth.uid) throw new ApiError(409, 'permission-denied', 'This invite is not yours.');
    if (invite.get('status') !== 'pending') throw new ApiError(412, 'failed-precondition', 'Invite is no longer pending.');
    tx.update(ref, { status: 'revoked' });
  });
  return { revoked: true };
}

// Existing Google accounts cannot be linked to an anonymous UID. Prove ownership
// of both sessions, then transfer the pair and its missions atomically.
async function upgradeGuest(auth, data) {
  if (auth.firebase?.sign_in_provider !== 'anonymous') throw new ApiError(412, 'failed-precondition', 'This session is not a guest.');
  const token = requireText(data?.accountToken, 10000, 'Google sign-in');
  let account;
  try { account = await getAuth(app).verifyIdToken(token, true); }
  catch { throw new ApiError(401, 'unauthenticated', 'Google sign-in could not be verified.'); }
  if (account.firebase?.sign_in_provider !== 'google.com' || account.uid === auth.uid) throw new ApiError(412, 'failed-precondition', 'Use a Google account to connect.');
  return db.runTransaction(async tx => {
    const guestRef = db.doc(`users/${auth.uid}`), accountRef = db.doc(`users/${account.uid}`);
    const [guest, target] = await Promise.all([tx.get(guestRef), tx.get(accountRef)]);
    const pairId = guest.exists ? guest.get('pairId') : null;
    if (!pairId) throw new ApiError(412, 'failed-precondition', 'Your guest pairing is not available.');
    if (target.exists && target.get('pairId')) throw new ApiError(412, 'already-paired', 'That Google account is already paired. Your guest missions are still available.');
    const pairRef = db.doc(`pairs/${pairId}`), pair = await tx.get(pairRef);
    if (!pair.exists || pair.get('status') !== 'active' || !pair.get('members').includes(auth.uid)) throw new ApiError(412, 'failed-precondition', 'Pairing is not active.');
    const missions = await tx.get(db.collection('missions').where('pairId', '==', pairId));
    const invites = await tx.get(db.collection('invites').where('usedBy', '==', auth.uid));
    if (missions.size + invites.size > 450) throw new ApiError(412, 'failed-precondition', 'This pairing needs help connecting its mission history. Your guest access is unchanged.');
    const name = guest.get('displayName');
    const names = { ...pair.get('names'), [account.uid]: name }; delete names[auth.uid];
    tx.update(pairRef, { members: pair.get('members').map(uid => uid === auth.uid ? account.uid : uid), names });
    tx.set(accountRef, { ...profile(name, account.picture), pairId,
      fcmTokens: [...new Set([...(guest.get('fcmTokens') || []), ...(target.exists ? target.get('fcmTokens') || [] : [])])].slice(0, 10) }, { merge: true });
    tx.update(guestRef, { pairId: null, fcmTokens: [] });
    for (const mission of missions.docs) {
      const fields = {};
      if (mission.get('fromUid') === auth.uid) fields.fromUid = account.uid;
      if (mission.get('toUid') === auth.uid) fields.toUid = account.uid;
      if (Object.keys(fields).length) tx.update(mission.ref, fields);
    }
    for (const invite of invites.docs) tx.update(invite.ref, { usedBy: account.uid });
    return { pairId };
  });
}

async function renameSelf(auth, data) {
  const uid = auth.uid;
  const displayName = requireText(data?.displayName, 60, 'Your name');
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (!user.exists) throw new ApiError(412, 'failed-precondition', 'Profile not found.');
    const pairRef = user.get('pairId') ? db.doc(`pairs/${user.get('pairId')}`) : null;
    const pair = pairRef ? await tx.get(pairRef) : null;
    tx.update(userRef, { displayName });
    if (pair?.exists && pair.get('members').includes(uid)) tx.update(pairRef, { [`names.${uid}`]: displayName });
  });
  return { displayName };
}

async function endPair(auth) {
  const uid = auth.uid;
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    const pairId = user.exists ? user.get('pairId') : null;
    if (!pairId) throw new ApiError(412, 'failed-precondition', 'You are not paired.');
    const pairRef = db.doc(`pairs/${pairId}`);
    const pair = await tx.get(pairRef);
    if (!pair.exists || !pair.get('members').includes(uid) || pair.get('status') !== 'active') throw new ApiError(412, 'failed-precondition', 'Pair is not active.');
    const refs = pair.get('members').map(member => db.doc(`users/${member}`));
    const profiles = await Promise.all(refs.map(ref => tx.get(ref)));
    tx.update(pairRef, { status: 'ended' });
    profiles.forEach((p, i) => { if (p.exists && p.get('pairId') === pairId) tx.update(refs[i], { pairId: null }); });
  });
  return { ended: true };
}

async function notifyUser(uid, title, body, missionId) {
  const snap = await db.doc(`users/${uid}`).get();
  const tokens = [...new Set(snap.exists ? snap.get('fcmTokens') || [] : [])].filter(t => typeof t === 'string').slice(0, 10);
  if (!tokens.length) return { sent: 0 };
  const result = await getMessaging(app).sendEachForMulticast({
    tokens, notification: { title, body }, webpush: { fcmOptions: { link: `${SITE}/#mission=${missionId}` } }, data: { missionId },
  });
  const dead = result.responses.flatMap((r, i) => !r.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(r.error?.code) ? [tokens[i]] : []);
  if (dead.length) await db.doc(`users/${uid}`).update({ fcmTokens: FieldValue.arrayRemove(...dead) });
  return { sent: result.successCount };
}

const nameOf = async uid => { const s = await db.doc(`users/${uid}`).get(); return (s.exists && s.get('displayName')) || 'Your person'; };

/**
 * The browser calls this right after it writes a mission (event "created") or changes its status ("status"). We never trust the
 * caller's description: the mission is re-read, the caller must be the right member, and the message is built from what is stored.
 * Each (mission, status) is sent at most once (a marker document), so retries and double taps cannot spam.
 */
async function notify(auth, data) {
  const missionId = requireText(data?.missionId, 100, 'Mission');
  const snap = await db.doc(`missions/${missionId}`).get();
  if (!snap.exists) throw new ApiError(404, 'not-found', 'Mission not found.');
  const m = snap.data();
  const status = m.status;
  let to; let body;
  if (status === 'sent') {
    if (auth.uid !== m.fromUid) throw new ApiError(409, 'permission-denied', 'Only the sender can announce a new mission.');
    to = m.toUid; body = `${await nameOf(m.fromUid)} sent you a mission`;
  } else if (['started', 'done', 'declined'].includes(status)) {
    if (auth.uid !== m.toUid) throw new ApiError(409, 'permission-denied', 'Only the recipient can report progress.');
    const name = await nameOf(m.toUid);
    to = m.fromUid;
    body = status === 'started' ? `${name} started: ${m.title}` : status === 'done' ? `${name} finished: ${m.title}` : `${name} can't do this one`;
  } else return { sent: 0 };
  try { await db.doc(`notifications/${missionId}_${status}`).create({ at: FieldValue.serverTimestamp(), to }); }
  catch (error) { if (error?.code === 6 || /already exists/i.test(error?.message || '')) return { sent: 0, duplicate: true }; throw error; }
  return notifyUser(to, status === 'sent' ? 'New mission' : 'Mission update', body, missionId);
}

async function reportSyncError(auth, data) {
  const scope = requireText(data?.scope, 20, 'Listener');
  const code = requireText(data?.code, 60, 'Error code');
  const version = requireText(data?.version, 40, 'Client version');
  if (!['auth', 'profile', 'pair', 'sent', 'incoming'].includes(scope)) throw new ApiError(400, 'invalid-argument', 'Unknown listener.');
  console.warn('client_sync_error', { uid: auth.uid, scope, code, version });
  return { recorded: true };
}

const routes = { createInvite, previewInvite, acceptInvite, revokeInvite, upgradeGuest, renameSelf, endPair, notify, reportSyncError };
const PUBLIC = new Set(['previewInvite']);

const reply = (status, payload) => ({ statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(payload) });

export async function handler(event) {
  try {
    const name = (event.rawPath || '').replace(/^\/v1(?=\/)/, '').replace(/^\/api\//, ''); // API Gateway includes the stage name in the path
    const route = routes[name];
    if (event.requestContext?.http?.method !== 'POST' || !route) throw new ApiError(404, 'not-found', 'Unknown endpoint.');
    let data = {};
    if (event.body) {
      try { data = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body); } catch { throw new ApiError(400, 'invalid-argument', 'Body must be JSON.'); }
    }
    let auth = null;
    if (!PUBLIC.has(name)) {
      const header = event.headers?.authorization || event.headers?.Authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (!token) throw new ApiError(401, 'unauthenticated', 'Sign in first.');
      try { auth = await getAuth(app).verifyIdToken(token); } catch { throw new ApiError(401, 'unauthenticated', 'Sign in again.'); }
    }
    return reply(200, { data: await route(auth, data) });
  } catch (error) {
    if (error instanceof ApiError) return reply(error.status, { error: { code: error.code, message: error.message } });
    console.error('unhandled', error);
    return reply(500, { error: { code: 'internal', message: 'Something went wrong.' } });
  }
}
