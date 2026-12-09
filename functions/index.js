const { randomBytes } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();
const db = getFirestore();
const region = 'europe-west1';
const options = { region, maxInstances: 10, enforceAppCheck: false };

function requireUid(request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  return request.auth.uid;
}

function requireText(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new HttpsError('invalid-argument', `${field} is required (max ${max} characters).`);
  }
  return value.trim();
}

function profile(uid, name, photoURL) {
  return { displayName: name, photoURL: photoURL || null, pairId: null, fcmTokens: [] };
}

exports.createInvite = onCall(options, async request => {
  const uid = requireUid(request);
  const inviteeLabel = requireText(request.data?.inviteeLabel, 60, 'Invitee name');
  const displayName = requireText(request.data?.displayName || request.auth.token.name, 60, 'Your name');
  const code = randomBytes(24).toString('base64url');
  const ref = db.doc(`invites/${code}`);
  const userRef = db.doc(`users/${uid}`);
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(now.toMillis() + 48 * 60 * 60 * 1000);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (user.exists && user.get('pairId')) throw new HttpsError('failed-precondition', 'You are already paired.');
    if (!user.exists) tx.create(userRef, profile(uid, displayName, request.auth.token.picture));
    else tx.update(userRef, { displayName });
    tx.create(ref, { code, createdBy: uid, creatorName: displayName, inviteeLabel,
      status: 'pending', createdAt: now, expiresAt, usedBy: null });
  });
  return { code, expiresAt: expiresAt.toDate().toISOString() };
});

exports.previewInvite = onCall(options, async request => {
  const code = requireText(request.data?.code, 100, 'Invite code');
  const snap = await db.doc(`invites/${code}`).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Invite not found.');
  const invite = snap.data();
  const status = invite.status === 'pending' && invite.expiresAt.toMillis() <= Date.now()
    ? 'expired' : invite.status;
  return { creatorName: invite.creatorName, inviteeLabel: invite.inviteeLabel, status };
});

exports.acceptInvite = onCall(options, async request => {
  const uid = requireUid(request);
  const code = requireText(request.data?.code, 100, 'Invite code');
  const displayName = requireText(request.data?.displayName, 60, 'Your name');
  const inviteRef = db.doc(`invites/${code}`);
  const recipientRef = db.doc(`users/${uid}`);
  return db.runTransaction(async tx => {
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists) throw new HttpsError('not-found', 'Invite not found.');
    const invite = inviteSnap.data();
    if (invite.status !== 'pending') throw new HttpsError('failed-precondition', 'Invite is already used or revoked.');
    if (invite.expiresAt.toMillis() <= Date.now()) throw new HttpsError('failed-precondition', 'Invite expired.');
    if (invite.createdBy === uid) throw new HttpsError('failed-precondition', 'You cannot accept your own invite.');
    const creatorRef = db.doc(`users/${invite.createdBy}`);
    const [creator, recipient] = await Promise.all([tx.get(creatorRef), tx.get(recipientRef)]);
    if (!creator.exists) throw new HttpsError('failed-precondition', 'Inviter is unavailable.');
    if (creator.get('pairId') || (recipient.exists && recipient.get('pairId'))) {
      throw new HttpsError('failed-precondition', 'One of you is already paired.');
    }
    const pairRef = db.collection('pairs').doc();
    const names = { [invite.createdBy]: creator.get('displayName'), [uid]: displayName };
    tx.create(pairRef, { members: [invite.createdBy, uid], names, status: 'active', createdAt: FieldValue.serverTimestamp() });
    tx.update(creatorRef, { pairId: pairRef.id });
    if (recipient.exists) tx.update(recipientRef, { pairId: pairRef.id, displayName });
    else tx.create(recipientRef, { ...profile(uid, displayName, request.auth.token.picture), pairId: pairRef.id });
    tx.update(inviteRef, { status: 'accepted', usedBy: uid });
    return { pairId: pairRef.id };
  });
});

exports.renameSelf = onCall(options, async request => {
  const uid = requireUid(request);
  const displayName = requireText(request.data?.displayName, 60, 'Your name');
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (!user.exists) throw new HttpsError('failed-precondition', 'Profile not found.');
    const pairRef = user.get('pairId') ? db.doc(`pairs/${user.get('pairId')}`) : null;
    const pair = pairRef ? await tx.get(pairRef) : null;
    tx.update(userRef, { displayName });
    if (pair?.exists && pair.get('members').includes(uid)) tx.update(pairRef, { [`names.${uid}`]: displayName });
  });
  return { displayName };
});

exports.endPair = onCall(options, async request => {
  const uid = requireUid(request);
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    const pairId = user.exists ? user.get('pairId') : null;
    if (!pairId) throw new HttpsError('failed-precondition', 'You are not paired.');
    const pairRef = db.doc(`pairs/${pairId}`);
    const pair = await tx.get(pairRef);
    if (!pair.exists || !pair.get('members').includes(uid) || pair.get('status') !== 'active') {
      throw new HttpsError('failed-precondition', 'Pair is not active.');
    }
    const members = pair.get('members');
    const refs = members.map(member => db.doc(`users/${member}`));
    const profiles = await Promise.all(refs.map(ref => tx.get(ref)));
    tx.update(pairRef, { status: 'ended' });
    profiles.forEach((profile, index) => {
      if (profile.exists && profile.get('pairId') === pairId) tx.update(refs[index], { pairId: null });
    });
  });
  return { ended: true };
});

async function notifyUser(uid, title, body, missionId) {
  const profile = await db.doc(`users/${uid}`).get();
  const tokens = [...new Set(profile.exists ? profile.get('fcmTokens') || [] : [])].filter(token => typeof token === 'string').slice(0, 10);
  if (!tokens.length) return;
  const result = await getMessaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    webpush: { fcmOptions: { link: `https://sidequester.aws.giuliovaccari.it/#mission=${missionId}` } },
    data: { missionId },
  });
  const invalid = result.responses.flatMap((response, index) =>
    !response.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(response.error?.code)
      ? [tokens[index]] : []);
  if (invalid.length) await db.doc(`users/${uid}`).update({ fcmTokens: FieldValue.arrayRemove(...invalid) });
}

async function nameFor(uid) {
  const profile = await db.doc(`users/${uid}`).get();
  return profile.exists ? profile.get('displayName') || 'Your person' : 'Your person';
}

exports.missionCreated = onDocumentCreated({ document: 'missions/{missionId}', region }, async event => {
  const mission = event.data?.data();
  if (!mission?.pairId || !mission.toUid) return;
  await notifyUser(mission.toUid, 'New mission', `${await nameFor(mission.fromUid)} sent you a mission`, event.params.missionId);
});

exports.missionUpdated = onDocumentUpdated({ document: 'missions/{missionId}', region }, async event => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!after?.pairId || before?.status === after.status) return;
  const name = await nameFor(after.toUid);
  const body = after.status === 'started' ? `${name} started: ${after.title}`
    : after.status === 'done' ? `${name} finished: ${after.title}`
      : after.status === 'declined' ? `${name} can't do this one` : null;
  if (body) await notifyUser(after.fromUid, 'Mission update', body, event.params.missionId);
});
