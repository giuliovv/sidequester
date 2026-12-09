import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';
import { GoogleAuthProvider, inMemoryPersistence, initializeAuth, linkWithPopup, onAuthStateChanged, signInAnonymously, signInWithCredential, signInWithPopup, signOut, type User } from 'firebase/auth';
import { deleteApp, initializeApp } from 'firebase/app';
import { arrayUnion, collection, deleteDoc, disableNetwork, doc, enableNetwork, onSnapshot, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, type Unsubscribe } from 'firebase/firestore';
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging';
import { app as firebaseApp, auth, db, googleProvider } from './firebase';

type Status = 'sent' | 'started' | 'done' | 'declined';
type Place = { name: string; lat: number; lng: number };
type Mission = { id: string; pairId: string; fromUid: string; toUid: string; title: string; note?: string; place?: Place; status: Status; createdAt?: { toDate(): Date }; startedAt?: { toDate(): Date }; doneAt?: { toDate(): Date }; reply?: string };
type Profile = { displayName: string; photoURL: string | null; pairId: string | null; fcmTokens: string[] };
type Pair = { members: string[]; names: Record<string, string>; status: 'active' | 'ended' };
type Invite = { creatorName: string; inviteeLabel: string; status: string };
type Screen = 'home' | 'invite' | 'accept' | 'compose' | 'received' | 'detail' | 'complete' | 'settings' | 'pick-place';
type OutboxItem = { mission: Omit<Mission, 'createdAt'>; queuedAt: number };

const app = document.querySelector<HTMLDivElement>('#app')!;
const DEFAULT_MAP_CENTER: L.LatLngExpression = [51.5074, -0.1278];
/** Calls the Sidequester API (a Lambda behind /api, see backend/). previewInvite is open; everything else sends the Firebase ID token. */
const call = <I, O>(name: string) => async (payload: I): Promise<{ data: O }> => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth.currentUser) headers.authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  const res = await fetch(`/api/${name}`, { method: 'POST', headers, body: JSON.stringify(payload ?? {}) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error?.message || 'Request failed.'), { code: body?.error?.code || 'internal' });
  return { data: body.data as O };
};
/** Tells the server a mission was just sent or changed so it can push the other person. Best effort: the live listeners still update both screens. */
const announce = (missionId: string) => { void call<{ missionId: string }, unknown>('notify')({ missionId }).catch(() => undefined); };
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const first = (name: string) => name.trim().split(/\s+/)[0] || 'your person';
const initials = (name: string) => first(name).slice(0, 1).toUpperCase();
const time = (value?: { toDate(): Date }) => value ? value.toDate().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'just now';
const icon = (title: string) => /milk|coffee|food|grocer|shop/i.test(title) ? '♧' : /bin|trash/i.test(title) ? '▤' : /parcel|package/i.test(title) ? '⬡' : '✦';
let inviteCode = location.hash.match(/^#pair=([A-Za-z0-9_-]{32})$/)?.[1] || null;

let user: User | null = null;
let profile: Profile | null = null;
let pair: Pair | null = null;
let pairId: string | null = null;
let owned: Mission[] = [];
let incoming: Mission[] = [];
let unsubs: Unsubscribe[] = [];
let screen: Screen = inviteCode ? 'accept' : 'home';
let selectedId: string | null = null;
let preview: Invite | null = null;
let inviteError = '';
let createdInvite: { code: string; label: string; expiresAt: string } | null = null;
let pushEnabled = false;
let draft = { title: '', note: '', place: null as Place | null };
let picked: L.LatLng | null = null;
let map: L.Map | null = null;
let geo: { lat: number; lng: number } | null = null;
let geoAttempted = false;
let busy = false;
let toastTimer = 0;
let syncError = '';
let sendingError = false;
let outboxBusy = false;
let completedOpen = false;
let authReady = false;
let joiningGuest = false;
let signingIn = false;

function partner(): { uid: string; name: string } | null {
  if (!user || !pair) return null;
  const uid = pair.members.find(id => id !== user!.uid);
  return uid ? { uid, name: pair.names[uid] || 'your person' } : null;
}
function allMissions(): Mission[] {
  return [...new Map([...owned, ...incoming].map(m => [m.id, m])).values()]
    .filter(m => m.pairId === pairId)
    .sort((a, b) => (b.createdAt?.toDate().getTime() || 0) - (a.createdAt?.toDate().getTime() || 0));
}
function selected(): Mission | null { return allMissions().find(m => m.id === selectedId) || null; }
function seenKey(): string { return `sidequester-seen-${user?.uid || 'guest'}`; }
function seen(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(seenKey()) || '[]') as string[]); } catch { return new Set(); } }
function markSeen(id: string): void { const values = seen(); values.add(id); localStorage.setItem(seenKey(), JSON.stringify([...values].slice(-500))); }
function outboxKey(): string { return `sidequester-outbox-${user?.uid || 'guest'}`; }
function inviteKey(): string { return `sidequester-invite-${user?.uid || 'guest'}`; }
function outbox(): OutboxItem[] { try { return JSON.parse(localStorage.getItem(outboxKey()) || '[]') as OutboxItem[]; } catch { return []; } }
function saveOutbox(items: OutboxItem[]): void { localStorage.setItem(outboxKey(), JSON.stringify(items)); }
function missionFields(mission: Omit<Mission, 'createdAt'>): Omit<Mission, 'id' | 'createdAt'> {
  const { id: _id, ...fields } = mission;
  return fields;
}
function loadCreatedInvite(): void {
  try {
    const value = JSON.parse(localStorage.getItem(inviteKey()) || 'null') as typeof createdInvite;
    createdInvite = value && new Date(value.expiresAt).getTime() > Date.now() ? value : null;
  } catch { createdInvite = null; }
}
function toast(message: string): void {
  const el = document.querySelector<HTMLElement>('#toast');
  if (!el) return;
  el.textContent = message; el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 4000);
}
function go(next: Screen, id?: string): void {
  screen = next;
  if (id) { selectedId = id; markSeen(id); }
  render();
}
let listenerEpoch = 0;
let retryingSync = false;
const syncFailures = new Map<string, string>();
const reportedFailures = new Set<string>();
function clearSyncError(scope: string): void {
  syncFailures.delete(scope);
  syncError = [...syncFailures.values()][0] || '';
}
function stopListeners(): void {
  listenerEpoch++;
  unsubs.forEach(stop => stop()); unsubs = []; owned = []; incoming = []; pair = null; pairId = null;
  syncFailures.clear(); syncError = '';
}
function onSyncError(error: Error, scope = 'auth'): void {
  const code = (error as { code?: string }).code || 'unknown';
  console.error('Sync failed', { scope, code, message: error.message });
  const message = code === 'permission-denied' ? 'Your mission access could not be verified. Try reconnecting.'
    : code === 'unauthenticated' ? 'Your session needs to reconnect. Please try again.'
      : code === 'resource-exhausted' ? 'Mission updates are temporarily busy. Please try again shortly.'
        : !navigator.onLine ? 'You’re offline. Saved missions are still available.'
          : 'Mission updates paused. Try reconnecting.';
  syncFailures.set(scope, message);
  syncError = [...syncFailures.values()][0] || '';
  const key = user?.uid + ':' + scope + ':' + code;
  if (user && !reportedFailures.has(key)) {
    reportedFailures.add(key);
    void call<{ scope: string; code: string; version: string }, unknown>('reportSyncError')({ scope, code, version: 'sync-recovery-1' }).catch(() => undefined);
  }
  render();
}
async function reconnectSync(): Promise<void> {
  const current = auth.currentUser;
  if (!current || retryingSync) return;
  retryingSync = true;
  try {
    await current.getIdToken(true);
    if (auth.currentUser?.uid !== current.uid) return;
    stopListeners();
    await disableNetwork(db);
    await enableNetwork(db);
    if (auth.currentUser?.uid !== current.uid) return;
    subscribeProfile(current.uid);
    render();
  } catch (error) { onSyncError(error as Error, 'auth'); }
  finally { retryingSync = false; }
}
function subscribeMissions(uid: string, activePairId: string): void {
  const epoch = listenerEpoch;
  const current = () => epoch === listenerEpoch && auth.currentUser?.uid === uid && pairId === activePairId;
  const ref = collection(db, 'missions');
  // Rules must be able to prove membership for every possible query result.
  unsubs.push(onSnapshot(query(ref, where('pairId', '==', activePairId), where('fromUid', '==', uid)), snap => {
    if (!current()) return;
    owned = snap.docs.map(d => ({ ...d.data(), id: d.id }) as Mission);
    clearSyncError('sent'); render();
  }, error => { if (current()) onSyncError(error, 'sent'); }));
  unsubs.push(onSnapshot(query(ref, where('pairId', '==', activePairId), where('toUid', '==', uid)), snap => {
    if (!current()) return;
    incoming = snap.docs.map(d => ({ ...d.data(), id: d.id }) as Mission);
    clearSyncError('incoming'); render();
  }, error => { if (current()) onSyncError(error, 'incoming'); }));
}
function subscribeProfile(uid: string): void {
  const epoch = listenerEpoch;
  const current = () => epoch === listenerEpoch && auth.currentUser?.uid === uid;
  unsubs.push(onSnapshot(doc(db, 'users', uid), snap => {
    if (!current()) return;
    clearSyncError('profile');
    if (!snap.exists()) {
      const account = auth.currentUser;
      if (account?.uid === uid) void runTransaction(db, async tx => {
        const ref = doc(db, 'users', uid);
        if (!(await tx.get(ref)).exists()) tx.set(ref, { displayName: account.displayName || 'Someone', photoURL: account.photoURL || null, pairId: null, fcmTokens: [] });
      }).catch(error => { if (current()) onSyncError(error, 'profile'); });
      return;
    }
    profile = snap.data() as Profile;
    if (profile.pairId !== pairId) {
      unsubs.slice(1).forEach(stop => stop()); unsubs.length = 1; owned = []; incoming = []; pair = null;
      for (const scope of ['pair', 'sent', 'incoming']) clearSyncError(scope);
      pairId = profile.pairId;
      if (pairId) {
        const activePairId = pairId;
        const pairCurrent = () => current() && pairId === activePairId;
        unsubs.push(onSnapshot(doc(db, 'pairs', activePairId), pairSnap => {
          if (!pairCurrent()) return;
          clearSyncError('pair');
          pair = pairSnap.exists() ? pairSnap.data() as Pair : null;
          if (pair?.status === 'active' && (screen === 'invite' || screen === 'accept')) screen = 'home';
          render();
        }, error => { if (pairCurrent()) onSyncError(error, 'pair'); }));
        subscribeMissions(uid, activePairId);
      }
    }
    if (profile.pairId && (screen === 'invite' || screen === 'accept')) screen = 'home';
    if (profile.pairId) { createdInvite = null; localStorage.removeItem(inviteKey()); }
    render();
    void flushOutbox();
  }, error => { if (current()) onSyncError(error, 'profile'); }));
}
async function loadInvite(): Promise<void> {
  if (!inviteCode) return;
  try { preview = (await call<{ code: string }, Invite>('previewInvite')({ code: inviteCode })).data; }
  catch (error) { console.error('Invite preview failed', error); inviteError = 'This invite could not be opened.'; }
  render();
  void joinAsGuest();
}
async function joinAsGuest(): Promise<void> {
  if (!authReady || !inviteCode || preview?.status !== 'pending' || joiningGuest || inviteError || (user && !user.isAnonymous) || profile?.pairId) return;
  joiningGuest = true;
  const code = inviteCode;
  render();
  try {
    if (!auth.currentUser) await signInAnonymously(auth);
    await call<{ code: string; displayName: string }, { pairId: string }>('acceptInvite')({ code, displayName: preview.inviteeLabel });
    inviteCode = null;
    history.replaceState(null, '', location.pathname);
    screen = 'home';
  } catch (error) {
    console.error('Guest invite failed', error);
    inviteError = error instanceof Error ? error.message : 'Could not open your missions. Please try again.';
  } finally { joiningGuest = false; render(); }
}
async function signIn(): Promise<void> {
  if (signingIn) return;
  signingIn = true;
  try {
    if (auth.currentUser?.isAnonymous) {
      try {
        const result = await linkWithPopup(auth.currentUser, googleProvider);
        await result.user.getIdToken(true);
        user = result.user;
      } catch (error) {
        if ((error as { code?: string }).code !== 'auth/credential-already-in-use') throw error;
        const credential = GoogleAuthProvider.credentialFromError(error as Parameters<typeof GoogleAuthProvider.credentialFromError>[0]);
        if (!credential) throw error;
        const secondary = initializeApp(firebaseApp.options, `guest-upgrade-${crypto.randomUUID()}`);
        try {
          const secondaryAuth = initializeAuth(secondary, { persistence: inMemoryPersistence });
          const account = await signInWithCredential(secondaryAuth, credential);
          if (profile?.pairId) await call<{ accountToken: string }, unknown>('upgradeGuest')({ accountToken: await account.user.getIdToken() });
          await signInWithCredential(auth, credential);
        } finally { await deleteApp(secondary); }
      }
      render();
      toast('Google connected. You can now send missions too.');
    } else await signInWithPopup(auth, googleProvider);
  } catch (error) {
    console.error('Sign-in failed', error);
    toast(error instanceof Error ? error.message : 'Sign-in failed. Your guest missions are still available.');
  } finally { signingIn = false; }
}
async function flushOutbox(): Promise<void> {
  if (!user || user.isAnonymous || !navigator.onLine || outboxBusy) return;
  outboxBusy = true;
  try {
    for (const item of outbox()) {
      if (item.mission.pairId !== pairId) continue;
      try {
        await setDoc(doc(db, 'missions', item.mission.id), { ...missionFields(item.mission), createdAt: serverTimestamp() });
        announce(item.mission.id);
        saveOutbox(outbox().filter(m => m.mission.id !== item.mission.id));
      } catch (error) { console.error('Outbox delivery failed', error); break; }
    }
  } finally { outboxBusy = false; render(); }
}
window.addEventListener('online', () => { void flushOutbox(); if (syncFailures.size) void reconnectSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && syncFailures.size) void reconnectSync(); });
window.addEventListener('hashchange', () => {
  const match = location.hash.match(/^#mission=([A-Za-z0-9_-]+)$/);
  if (match) go('received', match[1]);
  const invite = location.hash.match(/^#pair=([A-Za-z0-9_-]{32})$/);
  if (invite) {
    inviteCode = invite[1]; preview = null; inviteError = ''; screen = 'accept';
    render(); void loadInvite();
  }
});

function hero(extra = ''): string {
  return `<div class="hero ${extra}"><div class="brand">SIDEQUESTER</div><div class="hero-road road-a"></div><div class="hero-road road-b"></div><div class="hero-blocks">${Array.from({ length: 22 }, (_, i) => `<i style="--x:${(i * 61 + 13) % 97}%;--y:${(i * 37 + 8) % 89}%;--s:${16 + (i % 4) * 7}px"></i>`).join('')}</div><div class="hero-pin">${initials(profile?.displayName || user?.displayName || 'You')}</div><div class="hero-target">${extra === 'invite-hero' ? '?' : '♥'}</div></div>`;
}
function button(label: string, action: string, secondary = false): string { return `<button class="button ${secondary ? 'secondary' : ''}" data-action="${action}">${label}</button>`; }
function authButton(): string { return user && !user.isAnonymous ? '' : button('Continue with Google', 'sign-in'); }
function loadingView(): string {
  return `<div class="standalone"><div class="page-body" role="status" aria-live="polite"><h1>GETTING YOUR MISSIONS</h1><p>${esc(syncError || 'Connecting you and your person…')}</p>${syncError ? button('Reconnect', 'reconnect-sync', true) : ''}</div></div>`;
}
function inviteView(): string {
  if (!user || (user.isAnonymous && !pairId)) return `<div class="standalone">${hero('invite-hero')}<div class="page-body"><h1>WHO ARE YOU SENDING MISSIONS TO?</h1><p>Invite one person. Once they join, missions go straight to them.</p>${authButton()}</div></div>`;
  if (pairId) { screen = 'home'; return partner() ? homeView() : loadingView(); }
  const invite = createdInvite;
  return `<div class="standalone">${hero('invite-hero')}<div class="page-body"><h1>WHO ARE YOU SENDING MISSIONS TO?</h1><p>Invite one person. Once they join, missions go straight to them.</p><label>What do you call them?<input id="invitee-name" maxlength="60" value="${esc(invite?.label || '')}" placeholder="Their name"></label>${invite ? `<div class="invitation"><small>Your invite link</small><strong>${esc(location.origin + '/#pair=' + invite.code)}</strong><div class="button-row">${button('Copy link', 'copy-invite', true)}${button('Send invite', 'share-invite')}</div></div><p class="wait"><span class="diamond">◆</span> Waiting for ${esc(invite.label)} to join.<br><span>The link works once and expires in 48 hours.</span></p><button class="text-button" data-action="revoke-invite">Revoke invite</button>` : button('Create invite', 'create-invite')}</div></div>`;
}
function acceptView(): string {
  const name = preview?.creatorName || 'Someone';
  if ((!preview && !inviteError) || joiningGuest || (preview?.status === 'pending' && (!user || user.isAnonymous) && !inviteError)) return loadingView();
  const error = inviteError || (preview && preview.status !== 'pending' ? `This invite is ${preview.status}.` : '');
  return `<div class="standalone">${hero('accept-hero')}<div class="page-body"><h1>${esc(name).toUpperCase()} INVITED YOU</h1><p>${esc(name)} sends you small missions. You do them, and ${esc(name)} hears about it.</p>${error ? `<div class="state-card"><h2>${esc(error.toUpperCase())}</h2><p>Invites work once and last 48 hours. Ask ${esc(name)} to send a fresh link.</p>${button(`Copy a message to ${esc(name)}`, 'copy-expired', true)}${button('Try again', 'retry-invite', true)}</div>` : `<div class="sample"><small>What a mission looks like</small><strong>♧ &nbsp; Pick up oat milk on your way home</strong><span>From ${esc(name)}</span></div><label>The name ${esc(name)} will see<input id="join-name" maxlength="60" value="${esc(profile?.displayName || user?.displayName || '')}" placeholder="Your name"></label><div class="bottom-actions">${!user ? authButton() : `<small>Signed in with Google as ${esc(user.email || '')}</small>${button(`JOIN ${esc(name).toUpperCase()}`, 'accept-invite')}`}<small>You can leave the pairing any time in Settings.</small></div>`}</div></div>`;
}
function missionRow(m: Mission): string {
  const mine = m.toUid === user?.uid;
  const person = mine ? pair?.names[m.fromUid] : pair?.names[m.toUid];
  const state = m.status === 'sent' ? (mine ? 'New' : 'Waiting') : m.status === 'started' ? 'In progress' : m.status === 'done' ? 'Done' : 'Declined';
  const unseen = mine && m.status === 'sent' && !seen().has(m.id);
  const kind = m.status === 'done' ? 'done' : m.status === 'started' ? 'progress' : m.status === 'declined' ? 'declined' : 'waiting';
  const subline = `${mine ? 'From' : 'To'} ${person || 'your person'}${m.place ? ` · ${walkTime(m.place) || m.place.name}` : ''}`;
  return `<button class="mission-row ${selectedId === m.id ? 'selected' : ''}" data-action="open-mission" data-id="${esc(m.id)}"><span class="icon-tile">${icon(m.title)}${mine ? '<b>♥</b>' : ''}</span><span class="row-copy"><strong>${esc(m.title)}</strong><small>${esc(subline)}</small></span>${unseen ? '<span class="diamond">◆</span>' : `<span class="chip ${kind}">${state}</span>`}</button>`;
}
function homeView(): string {
  const p = partner();
  const missions = allMissions();
  const active = missions.filter(m => m.status !== 'done' && m.status !== 'declined');
  const forYou = active.filter(m => m.toUid === user?.uid);
  const sent = active.filter(m => m.fromUid === user?.uid);
  const completed = missions.filter(m => m.status === 'done' || m.status === 'declined');
  if (!p) return pairId ? loadingView() : inviteView();
  return `<div class="home-layout"><div class="home-pane"><header class="pair-header"><span class="avatars"><i>${initials(profile?.displayName || 'You')}</i><i>${initials(p.name)}</i></span><span>Paired with ${esc(first(p.name))}</span><button class="round" data-action="settings" aria-label="Manage pairing">⚙</button></header><div class="home-map">${hero('home-hero')}</div><div class="home-content"><h1>MISSIONS</h1>${syncError ? `<div class="warning" role="alert">${esc(syncError)}${button('Reconnect', 'reconnect-sync', true)}</div>` : ''}${outbox().length ? `<p class="warning">${outbox().length} mission${outbox().length === 1 ? '' : 's'} waiting to send. ${button('Try again', 'retry-outbox', true)}</p>` : ''}<section><h2>FOR YOU</h2>${forYou.length ? forYou.map(missionRow).join('') : `<div class="empty-mini"><strong>Nothing waiting</strong><p>When ${esc(first(p.name))} sends a mission, it lands here. Until then, you could send one back.</p></div>`}</section><section><h2>SENT BY YOU</h2>${sent.length ? sent.map(missionRow).join('') : '<p class="empty-line">No missions sent yet.</p>'}</section><details class="completed" ${completedOpen ? 'open' : ''}><summary>Completed <span>${completed.length}</span></summary>${completed.map(missionRow).join('') || '<p>Nothing completed yet.</p>'}</details></div><div class="sticky-cta">${button(user?.isAnonymous ? `CONNECT GOOGLE TO SEND TO ${esc(first(p.name).toUpperCase())}` : `NEW MISSION FOR ${esc(first(p.name).toUpperCase())}`, 'compose')}</div></div><div class="desktop-map">${hero('desktop-hero')}<div class="desktop-prompt">Select a mission to see its details.</div></div></div>`;
}
function composeView(): string {
  const p = partner();
  return `<div class="standalone compose"><header class="screen-header"><button data-action="home">Cancel</button><span>Draft saved</span></header><div class="page-body"><h2><span class="avatar">${initials(p?.name || '?')}</span> NEW MISSION FOR ${esc(first(p?.name || 'YOUR PERSON').toUpperCase())}</h2><label>What's the mission?<textarea id="mission-title" class="title-input" maxlength="70" rows="2" placeholder="Pick up oat milk on your way home">${esc(draft.title)}</textarea></label><div class="quick-ideas"><button data-action="idea" data-value="Take out the bins">Take out the bins</button><button data-action="idea" data-value="Grab a coffee">Grab a coffee</button></div><label>Note for ${esc(first(p?.name || 'them'))} (optional)<textarea id="mission-note" maxlength="240" rows="2" placeholder="Anything they should know">${esc(draft.note)}</textarea></label><label>Place (optional)</label>${draft.place ? `<div class="place-preview"><div class="mini-map"></div><strong>${esc(draft.place.name)}</strong><button data-action="remove-place">Remove</button></div>` : `<button class="place-add" data-action="pick-place">＋ Add a place on the map</button>`}<p class="hint">No place needed for things like the bins.</p>${sendingError ? `<div class="state-card"><strong>MISSION NOT SENT</strong><p>No connection. It's saved on this phone and will send when you're back online.</p>${button('Try again', 'retry-outbox')}${button('Keep as draft', 'home', true)}</div>` : ''}</div><div class="bottom-actions">${button(`SEND TO ${esc(first(p?.name || 'THEM').toUpperCase())}`, 'send-mission')}</div></div>`;
}
function walkTime(place: Place): string | null {
  if (!geo) return null;
  const r = Math.PI / 180, dLat = (place.lat - geo.lat) * r, dLng = (place.lng - geo.lng) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(geo.lat * r) * Math.cos(place.lat * r) * Math.sin(dLng / 2) ** 2;
  return `${Math.max(1, Math.round(2 * 6371 * Math.asin(Math.sqrt(a)) / 4.8 * 60))} min walk`;
}
function getGeo(): void {
  if (geoAttempted || !navigator.geolocation) return;
  geoAttempted = true;
  navigator.geolocation.getCurrentPosition(pos => { geo = { lat: pos.coords.latitude, lng: pos.coords.longitude }; render(); }, () => {}, { timeout: 8000, enableHighAccuracy: false });
}
function detailView(): string {
  const m = selected();
  if (!m) return `<div class="standalone"><div class="page-body"><h1>MISSION NOT FOUND</h1>${button('Back to missions', 'home')}</div></div>`;
  const sender = pair?.names[m.fromUid] || 'Your person';
  const recipient = m.toUid === user?.uid;
  if (m.place) getGeo();
  const progress = m.status === 'started';
  return `<div class="detail-layout"><div class="detail-map ${m.place ? '' : 'no-place'}">${m.place ? '<div id="map"></div>' : hero('detail-hero')}<button class="back" data-action="home" aria-label="Back to missions">‹</button>${m.place ? `<span class="distance">${esc(walkTime(m.place) || m.place.name)}</span><span class="place-tag">${esc(m.place.name)}</span>` : ''}</div><div class="detail-bottom ${progress ? 'progress-view' : ''}">${progress ? `<div class="drag-handle"></div><p><span class="chip progress">In progress</span> Started ${time(m.startedAt)} · From ${esc(sender)}</p>` : ''}<div class="callout"><div class="callout-heading"><span class="avatar">${initials(sender)}</span><h1>${esc(m.title.toUpperCase())}</h1></div><p class="appreciate">♥ &nbsp; ${esc(first(sender))} will appreciate this</p>${m.note ? `<p>${esc(m.note)}</p>` : ''}${progress && m.place ? `<div class="detail-line">Place <span>${esc(m.place.name)}</span></div>` : ''}</div><div class="detail-actions">${recipient && m.status === 'sent' ? `${button('START MISSION', 'start-mission')}<button class="text-button" data-action="decline-mission">I can't do this one</button>` : recipient && progress ? `${button('MARK AS DONE', 'done-mission')}${m.place ? button('OPEN IN MAPS', 'open-maps', true) : ''}` : `<span class="chip ${m.status === 'done' ? 'done' : 'waiting'}">${m.status === 'sent' ? 'Waiting' : m.status === 'done' ? 'Done' : m.status === 'declined' ? 'Declined' : 'In progress'}</span>`}${!recipient && m.status === 'sent' ? '<button class="text-button" data-action="delete-mission">Cancel mission</button>' : ''}</div></div></div>`;
}
function completeView(): string {
  const m = selected(); const sender = m ? pair?.names[m.fromUid] || 'Your person' : 'Your person';
  return `<div class="completion"><div class="complete-body"><div class="check-ring"><span>✓<b>♥</b></span></div><h1>MISSION<br>COMPLETE</h1><p>${esc(first(sender))} has been told.</p><h2>♥ &nbsp; ${esc(first(sender))} will appreciate this</h2></div><div class="complete-bottom"><div class="recap"><strong>${esc(m?.title || 'Mission')}</strong><small>Completed ${time(m?.doneAt)} · From ${esc(sender)}</small></div>${button('BACK TO MISSIONS', 'home', true)}<button class="button outline" data-action="reply">Tell ${esc(first(sender))} something</button></div></div>`;
}
function settingsView(): string {
  const p = partner();
  return `<div class="standalone"><header class="screen-header"><button data-action="home">‹ Back</button></header><div class="page-body"><h1>YOUR PAIRING</h1><p>Paired with ${esc(p?.name || 'your person')}.</p>${user?.isAnonymous ? `<p class="hint">Your missions are available on this device. Connect Google to send missions and keep access on other devices.</p>${authButton()}` : ''}<label>Your name<input id="rename-name" maxlength="60" value="${esc(profile?.displayName || '')}"></label>${button('Save name', 'rename', true)}${button(pushEnabled ? 'Notifications enabled' : 'Enable notifications', 'enable-push', true)}<p class="hint">Notifications are optional. Missions also update live in the app.</p>${button('Leave pairing', 'unpair', true)}<p class="hint">Leaving ends this connection for both of you. Existing missions will no longer appear.</p>${button('Sign out', 'sign-out', true)}</div></div>`;
}
async function enablePush(): Promise<void> {
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  if (!user || !vapidKey) { toast('Push is not configured yet. Missions still update live.'); return; }
  if (!await isSupported() || !('serviceWorker' in navigator)) { toast('This browser does not support push.'); return; }
  if (await Notification.requestPermission() !== 'granted') { toast('Notifications were not enabled.'); return; }
  const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
  const messaging = getMessaging(firebaseApp);
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) { toast('Could not register for notifications.'); return; }
  await updateDoc(doc(db, 'users', user.uid), { fcmTokens: arrayUnion(token) });
  onMessage(messaging, payload => toast(payload.notification?.body || 'Mission update'));
  pushEnabled = true;
  toast('Notifications enabled.');
  render();
}
function pickerView(): string {
  return `<div class="picker"><header class="screen-header"><button data-action="compose">‹ Back</button><strong>Pick a place</strong></header><div class="picker-map"><div id="map"></div><button class="map-locate" data-action="locate-me" aria-label="Locate me">◎ Locate me</button></div><div class="picker-controls"><label>Place name<input id="place-name" maxlength="100" placeholder="e.g. Corner shop" value="${esc(draft.place?.name || '')}"></label><p>Tap the map to drop a pin.</p>${button('USE THIS PLACE', 'use-place')}</div></div>`;
}
function render(): void {
  if (map) { map.remove(); map = null; }
  if (!authReady || (user && !profile) || (pairId && !pair)) {
    app.innerHTML = `${loadingView()}<div id="toast" class="toast" role="status" aria-live="polite"></div>`;
    return;
  }
  if (screen === 'home' && !pairId && !inviteCode) screen = 'invite';
  const content = screen === 'invite' ? inviteView() : screen === 'accept' ? acceptView() : screen === 'compose' ? composeView() : screen === 'received' || screen === 'detail' ? detailView() : screen === 'complete' ? completeView() : screen === 'settings' ? settingsView() : screen === 'pick-place' ? pickerView() : homeView();
  app.innerHTML = `${content}<div id="toast" class="toast" role="status" aria-live="polite"></div>`;
  if (screen === 'compose') document.querySelector<HTMLTextAreaElement>('#mission-title')?.focus();
  if (screen === 'pick-place' || ((screen === 'received' || screen === 'detail') && selected()?.place)) window.setTimeout(initMap, 0);
}
function initMap(): void {
  const node = document.querySelector<HTMLElement>('#map'); if (!node || map) return;
  const place = screen === 'pick-place' ? draft.place : selected()?.place;
  const center: L.LatLngExpression = place ? [place.lat, place.lng] : geo ? [geo.lat, geo.lng] : DEFAULT_MAP_CENTER;
  map = L.map(node, { zoomControl: false, attributionControl: true }).setView(center, 15);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  if (screen === 'pick-place') {
    if (place) picked = L.latLng(place.lat, place.lng);
    let marker: L.Marker | null = null;
    const setMarker = (point: L.LatLng) => { if (marker) marker.remove(); picked = point; marker = L.marker(point, { icon: pinIcon() }).addTo(map!); };
    if (picked) setMarker(picked);
    map.on('click', event => setMarker(event.latlng));
  } else if (place) {
    L.marker([place.lat, place.lng], { icon: pinIcon() }).addTo(map);
    if (geo) {
      const points: L.LatLngExpression[] = [[geo.lat, geo.lng], [place.lat, place.lng]];
      L.polyline(points, { color: '#fff', weight: 11, opacity: .95 }).addTo(map);
      L.polyline(points, { color: '#F05A9C', weight: 6 }).addTo(map);
      L.circleMarker([geo.lat, geo.lng], { color: '#151A2B', fillColor: '#fff', fillOpacity: 1, radius: 10, weight: 4 }).addTo(map);
      map.fitBounds(L.latLngBounds(points).pad(.7));
    }
  }
}
function pinIcon(): L.DivIcon { return L.divIcon({ className: 'pin-wrap', html: '<span class="map-pin">♥</span>', iconSize: [56, 56], iconAnchor: [28, 28] }); }

async function act(action: string, target: HTMLElement): Promise<void> {
  if (busy && !['home', 'compose'].includes(action)) return;
  const p = partner();
  try {
    if (action === 'sign-in') return void await signIn();
    if (action === 'sign-out') {
      if (user?.isAnonymous && !confirm('Signing out removes guest access from this browser. Connect Google first to keep access. Sign out anyway?')) return;
      await signOut(auth); go('invite'); return;
    }
    if (action === 'home') { sendingError = false; go('home'); return; }
    if (action === 'compose') {
      if (user?.isAnonymous) { await signIn(); if (auth.currentUser?.isAnonymous) return; }
      go('compose'); return;
    }
    if (action === 'reconnect-sync') { await reconnectSync(); return; }
    if (action === 'settings') { go('settings'); return; }
    if (action === 'enable-push') { await enablePush(); return; }
    if (action === 'pick-place') { go('pick-place'); return; }
    if (action === 'locate-me') {
      if (!map || screen !== 'pick-place') return;
      if (!navigator.geolocation) { toast('Location is not supported by this browser. You can still choose a place on the map.'); return; }
      const currentMap = map;
      const control = target as HTMLButtonElement;
      control.disabled = true;
      control.textContent = 'Locating…';
      navigator.geolocation.getCurrentPosition(position => {
        geo = { lat: position.coords.latitude, lng: position.coords.longitude };
        if (map !== currentMap) return;
        currentMap.setView([geo.lat, geo.lng], 16);
        control.disabled = false;
        control.textContent = '◎ Locate me';
        toast('Map centred on you. Tap to choose the mission’s place.');
      }, error => {
        if (map !== currentMap) return;
        control.disabled = false;
        control.textContent = '◎ Locate me';
        toast(error.code === 1 ? 'Location permission denied. Allow location in your browser settings, or choose a place on the map.' : 'Could not find your location. Try again or choose a place on the map.');
      }, { timeout: 10000, maximumAge: 60000, enableHighAccuracy: true });
      return;
    }
    if (action === 'open-mission') { const id = target.dataset.id; if (id) go('received', id); return; }
    if (action === 'idea') { draft.title = target.dataset.value || ''; go('compose'); return; }
    if (action === 'remove-place') { draft.place = null; go('compose'); return; }
    if (action === 'use-place') {
      const name = document.querySelector<HTMLInputElement>('#place-name')?.value.trim();
      if (!picked || !name) { toast('Drop a pin and name the place.'); return; }
      draft.place = { name, lat: picked.lat, lng: picked.lng }; go('compose'); return;
    }
    if (action === 'create-invite') {
      if (user?.isAnonymous) { await signIn(); return; }
      const label = document.querySelector<HTMLInputElement>('#invitee-name')?.value.trim();
      if (!label) { toast('Enter their name first.'); return; }
      busy = true;
      const result = await call<{ inviteeLabel: string; displayName: string }, { code: string; expiresAt: string }>('createInvite')({ inviteeLabel: label, displayName: profile?.displayName || user?.displayName || 'Someone' });
      createdInvite = { code: result.data.code, label, expiresAt: result.data.expiresAt };
      localStorage.setItem(inviteKey(), JSON.stringify(createdInvite)); render(); return;
    }
    if (action === 'copy-invite' || action === 'share-invite') {
      if (!createdInvite) return;
      const url = `${location.origin}/#pair=${createdInvite.code}`;
      if (action === 'share-invite' && navigator.share) await navigator.share({ title: 'Join me on Sidequester', url });
      else { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
      return;
    }
    if (action === 'copy-expired') { await navigator.clipboard.writeText(`Could you send me a fresh Sidequester invite?`); toast('Message copied.'); return; }
    if (action === 'retry-invite') { inviteError = ''; await loadInvite(); return; }
    if (action === 'revoke-invite') {
      if (!createdInvite) return;
      await call<{ code: string }, unknown>('revokeInvite')({ code: createdInvite.code });
      createdInvite = null; localStorage.removeItem(inviteKey()); render(); return;
    }
    if (action === 'accept-invite') {
      const name = document.querySelector<HTMLInputElement>('#join-name')?.value.trim();
      if (!inviteCode || !name) { toast('Enter your name first.'); return; }
      busy = true;
      await call<{ code: string; displayName: string }, { pairId: string }>('acceptInvite')({ code: inviteCode, displayName: name });
      inviteCode = null;
      history.replaceState(null, '', location.pathname); go('home'); toast('You are connected.'); return;
    }
    if (action === 'send-mission') {
      if (user?.isAnonymous) { await signIn(); return; }
      const title = draft.title.trim();
      if (!title || !p || !pairId || !user) { toast(title ? 'Your pairing is not ready.' : 'Add a mission title.'); return; }
      const mission: Omit<Mission, 'createdAt'> = { id: crypto.randomUUID(), pairId, fromUid: user.uid, toUid: p.uid, title, status: 'sent' };
      if (draft.note.trim()) mission.note = draft.note.trim();
      if (draft.place) mission.place = draft.place;
      if (!navigator.onLine) { saveOutbox([...outbox(), { mission, queuedAt: Date.now() }]); sendingError = true; render(); return; }
      busy = true;
      try {
        await Promise.race([setDoc(doc(db, 'missions', mission.id), { ...missionFields(mission), createdAt: serverTimestamp() }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('send timeout')), 8000))]);
        announce(mission.id);
        draft = { title: '', note: '', place: null }; sendingError = false; go('home'); toast(`Mission sent to ${first(p.name)}.`);
      } catch (error) {
        console.error('Send failed', error); saveOutbox([...outbox(), { mission, queuedAt: Date.now() }]); sendingError = true; render();
      }
      return;
    }
    if (action === 'retry-outbox') { await flushOutbox(); if (!outbox().length) { sendingError = false; go('home'); } return; }
    if (action === 'start-mission' || action === 'decline-mission' || action === 'done-mission') {
      const m = selected(); if (!m) return;
      const status: Status = action === 'start-mission' ? 'started' : action === 'done-mission' ? 'done' : 'declined';
      busy = true;
      await updateDoc(doc(db, 'missions', m.id), { status, ...(status === 'started' ? { startedAt: serverTimestamp() } : status === 'done' ? { doneAt: serverTimestamp() } : {}) });
      announce(m.id);
      go(status === 'done' ? 'complete' : status === 'started' ? 'detail' : 'home'); return;
    }
    if (action === 'delete-mission') { const m = selected(); if (m && confirm('Cancel this mission?')) { await deleteDoc(doc(db, 'missions', m.id)); go('home'); } return; }
    if (action === 'open-maps') { const place = selected()?.place; if (place) window.open(`https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}`, '_blank', 'noopener,noreferrer'); return; }
    if (action === 'reply') {
      const m = selected(); if (!m) return;
      const text = prompt('Tell them something (optional)', '')?.trim();
      if (text && text.length <= 240) { await updateDoc(doc(db, 'missions', m.id), { reply: text }); toast('Message added.'); }
      return;
    }
    if (action === 'rename') {
      const name = document.querySelector<HTMLInputElement>('#rename-name')?.value.trim(); if (!name) return;
      await call<{ displayName: string }, unknown>('renameSelf')({ displayName: name }); toast('Name updated.'); return;
    }
    if (action === 'unpair') {
      if (!confirm('End this pairing for both of you?')) return;
      await call<unknown, unknown>('endPair')({}); go('invite'); return;
    }
  } catch (error) { console.error(action, error); toast(error instanceof Error ? error.message : 'Could not complete that action.'); }
  finally { busy = false; }
}
app.addEventListener('click', event => { const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]'); if (target?.dataset.action) void act(target.dataset.action, target); });
app.addEventListener('input', event => { const input = event.target as HTMLInputElement | HTMLTextAreaElement; if (input.id === 'mission-title') draft.title = input.value; if (input.id === 'mission-note') draft.note = input.value; });
app.addEventListener('toggle', event => { if (event.target instanceof HTMLDetailsElement) completedOpen = event.target.open; }, true);
onAuthStateChanged(auth, current => {
  authReady = true;
  stopListeners(); user = current; profile = null; syncError = '';
  loadCreatedInvite();
  if (current) subscribeProfile(current.uid);
  else if (!inviteCode) screen = 'invite';
  render();
  if (current) void flushOutbox();
  void joinAsGuest();
}, error => onSyncError(error));
void loadInvite();
if (location.hash.startsWith('#mission=')) { screen = 'received'; selectedId = location.hash.slice(9); }
render();
