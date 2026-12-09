import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';

type Kind = 'errand' | 'food' | 'surprise' | 'other';
type Mission = {
  id: string;
  title: string;
  details: string;
  kind: Kind;
  lat: number;
  lng: number;
  createdAt: string;
  done: boolean;
  example?: boolean;
};

const STORAGE_KEY = 'sidequest-city.missions.v1';
const DEFAULT_CENTER: L.LatLngExpression = [41.901, 12.496];
const kindLabels: Record<Kind, string> = {
  errand: 'Errand', food: 'Food run', surprise: 'Surprise', other: 'Side quest',
};
const kindGlyphs: Record<Kind, string> = {
  errand: '◈', food: '✦', surprise: '✳', other: '◆',
};

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <main class="shell">
    <section class="map-panel" aria-label="Mission map">
      <div id="map"></div>
      <div class="map-grain" aria-hidden="true"></div>
      <header class="topbar">
        <div class="brand"><span class="brand-mark">✳</span><span>SIDEQUEST<span class="brand-accent"> CITY</span></span></div>
        <span class="topbar-tag">EVERYDAY ADVENTURES</span>
      </header>
      <div class="map-status"><span class="status-dot"></span><span id="status-copy">YOUR CITY IS OPEN</span></div>
      <div class="map-tools">
        <button class="map-tool" id="locate-btn" type="button" title="Find my location" aria-label="Find my location"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg></button>
        <button class="map-tool" id="zoom-in" type="button" title="Zoom in" aria-label="Zoom in">+</button>
        <button class="map-tool" id="zoom-out" type="button" title="Zoom out" aria-label="Zoom out">-</button>
      </div>
      <button class="pin-cancel" id="pin-cancel" type="button">CANCEL PIN</button>
      <div class="map-coordinate" id="coordinate-copy">41°54′ N / 12°29′ E</div>
    </section>

    <aside class="mission-panel">
      <div class="panel-top"><span class="eyebrow"><span class="eyebrow-line"></span> THE MISSION BOARD</span><span class="chapter">CHAPTER 01 / REAL LIFE</span></div>
      <div class="intro"><p class="intro-kicker">THE CITY'S CALLING</p><h1>Make the<br /> <em>ordinary</em><br /> legendary<span class="title-period">.</span></h1><p class="intro-copy">A grocery run. A surprise coffee. That thing you keep forgetting. Pin it, send it, make it a mission.</p></div>
      <div class="board-heading"><div><span class="eyebrow">ACTIVE MISSIONS</span><strong id="mission-count">00</strong></div><button id="new-mission" class="new-btn" type="button"><span>+</span> NEW MISSION</button></div>
      <div class="mission-list" id="mission-list" aria-live="polite"></div>
      <div class="panel-footer"><span>✳</span> AN ORDINARY DAY, BUT BETTER. <span class="footer-version">V 0.1</span></div>
    </aside>
  </main>
  <dialog id="mission-dialog" class="mission-dialog" aria-labelledby="dialog-title">
    <form id="mission-form" method="dialog">
      <div class="dialog-heading"><div><span class="eyebrow">NEW SIDE QUEST</span><h2 id="dialog-title">Brief your player<span>.</span></h2></div><button type="button" id="close-dialog" class="icon-close" aria-label="Close">×</button></div>
      <label class="field-label" for="title-input">MISSION TITLE</label>
      <input id="title-input" name="title" maxlength="70" required placeholder="e.g. Pick up groceries" autocomplete="off" />
      <label class="field-label" for="details-input">THE DETAILS <small>OPTIONAL</small></label>
      <textarea id="details-input" name="details" maxlength="240" rows="3" placeholder="Oat milk, lemons, and the good pasta..."></textarea>
      <span class="field-label">MISSION TYPE</span>
      <div class="kind-options" role="group" aria-label="Mission type">
        <label><input type="radio" name="kind" value="errand" checked /><span>◈ Errand</span></label>
        <label><input type="radio" name="kind" value="food" /><span>✦ Food run</span></label>
        <label><input type="radio" name="kind" value="surprise" /><span>✳ Surprise</span></label>
        <label><input type="radio" name="kind" value="other" /><span>◆ Other</span></label>
      </div>
      <div class="pin-field"><div><span class="field-label">DESTINATION</span><p id="pin-label">Tap the map to place your mission pin.</p></div><button type="button" id="pick-location" class="small-button">PICK ON MAP ↗</button></div>
      <div class="form-actions"><button type="button" id="cancel-dialog" class="cancel-button">CANCEL</button><button type="submit" class="submit-button">POST MISSION <span>↗</span></button></div>
    </form>
  </dialog>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
`;

const map = L.map('map', { zoomControl: false }).setView(DEFAULT_CENTER, 14);
function visibleMapCenter(target: L.LatLngExpression, zoom: number): L.LatLng {
  const sheet = document.querySelector<HTMLElement>('.mission-panel');
  const offset = window.innerWidth <= 860 && sheet ? sheet.getBoundingClientRect().height * 0.28 : 0;
  return map.unproject(map.project(L.latLng(target), zoom).add(L.point(0, offset)), zoom);
}
map.setView(visibleMapCenter(DEFAULT_CENTER, 14), 14);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>',
}).addTo(map);

const dialog = document.querySelector<HTMLDialogElement>('#mission-dialog')!;
const form = document.querySelector<HTMLFormElement>('#mission-form')!;
const list = document.querySelector<HTMLDivElement>('#mission-list')!;
const toast = document.querySelector<HTMLDivElement>('#toast')!;
const pinLabel = document.querySelector<HTMLParagraphElement>('#pin-label')!;
let missions = loadMissions();
let selectedId: string | null = null;
let placingPin = false;
let draftLocation: L.LatLng | null = null;
let draftMarker: L.Marker | null = null;
let markers: L.Marker[] = [];
let toastTimer: number | undefined;

function isMission(value: unknown): value is Mission {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<Mission>;
  return typeof m.id === 'string' && typeof m.title === 'string' && m.title.length <= 70 &&
    typeof m.details === 'string' && m.details.length <= 240 &&
    typeof m.lat === 'number' && m.lat >= -90 && m.lat <= 90 &&
    typeof m.lng === 'number' && m.lng >= -180 && m.lng <= 180 &&
    typeof m.createdAt === 'string' && typeof m.done === 'boolean' &&
    ['errand', 'food', 'surprise', 'other'].includes(String(m.kind));
}

function loadMissions(): Mission[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed: unknown = JSON.parse(stored);
      if (Array.isArray(parsed)) return parsed.filter(isMission).slice(0, 100);
    }
  } catch { /* An unavailable storage area should not prevent using the map. */ }
  return [{ id: 'sample-groceries', title: 'The grocery run', details: 'Milk, lemons, and something good for dinner.', kind: 'food', lat: 41.9033, lng: 12.4983, createdAt: new Date().toISOString(), done: false, example: true }];
}

function saveMissions(): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(missions)); }
  catch { showToast('Browser storage is unavailable. This mission will not persist.'); }
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 3500);
}

function markerIcon(mission: Mission, selected: boolean): L.DivIcon {
  return L.divIcon({
    className: 'mission-marker-wrap',
    html: `<div class="mission-marker ${mission.done ? 'is-done' : ''} ${selected ? 'is-selected' : ''}"><span>${kindGlyphs[mission.kind]}</span></div>`,
    iconSize: [48, 58], iconAnchor: [24, 54],
  });
}

function render(): void {
  markers.forEach(marker => map.removeLayer(marker));
  markers = [];
  list.replaceChildren();
  const active = missions.filter(m => !m.done).length;
  document.querySelector('#mission-count')!.textContent = String(active).padStart(2, '0');

  if (missions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<span>✳</span><strong>Nothing on the radar.</strong><p>Your next side quest starts with one pin.</p>';
    list.append(empty);
  }

  missions.slice().reverse().forEach((mission, index) => {
    const marker = L.marker([mission.lat, mission.lng], { icon: markerIcon(mission, selectedId === mission.id) }).addTo(map);
    marker.on('click', () => selectMission(mission.id, false));
    markers.push(marker);

    const card = document.createElement('article');
    card.className = `mission-card ${mission.done ? 'completed' : ''} ${selectedId === mission.id ? 'selected' : ''}`;
    const top = document.createElement('div');
    top.className = 'card-top';
    const type = document.createElement('span');
    type.className = 'mission-kind';
    type.textContent = `${kindGlyphs[mission.kind]} ${kindLabels[mission.kind].toUpperCase()}`;
    const number = document.createElement('span');
    number.className = 'mission-number';
    number.textContent = mission.example ? 'EXAMPLE MISSION' : `QUEST ${String(missions.length - index).padStart(2, '0')}`;
    top.append(type, number);
    const title = document.createElement('h3');
    title.textContent = mission.title;
    const details = document.createElement('p');
    details.className = 'mission-description';
    details.textContent = mission.details || 'A little detour worth taking.';
    const footer = document.createElement('div');
    footer.className = 'card-actions';
    const go = actionButton('↗ OPEN MAP', () => selectMission(mission.id, true));
    const share = actionButton('◇ SHARE', () => void shareMission(mission));
    const done = actionButton(mission.done ? '↺ REOPEN' : '✓ COMPLETE', () => toggleDone(mission.id));
    const remove = actionButton('×', () => removeMission(mission.id), 'remove-mission');
    remove.title = 'Delete mission';
    remove.setAttribute('aria-label', `Delete ${mission.title}`);
    footer.append(go, share, done, remove);
    card.append(top, title, details, footer);
    list.append(card);
  });
}

function actionButton(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function selectMission(id: string, fly: boolean): void {
  const mission = missions.find(m => m.id === id);
  if (!mission) return;
  selectedId = id;
  render();
  if (fly) {
    const zoom = Math.max(map.getZoom(), 15);
    map.flyTo(visibleMapCenter([mission.lat, mission.lng], zoom), zoom, { duration: 0.8 });
  }
  document.querySelector('.mission-card.selected')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function toggleDone(id: string): void {
  missions = missions.map(m => m.id === id ? { ...m, done: !m.done } : m);
  const mission = missions.find(m => m.id === id)!;
  saveMissions(); render();
  showToast(mission.done ? 'MISSION COMPLETE. Nice work.' : 'Mission back on the board.');
}

function removeMission(id: string): void {
  missions = missions.filter(m => m.id !== id);
  if (selectedId === id) selectedId = null;
  saveMissions(); render(); showToast('Mission removed.');
}

function encodeMission(mission: Mission): string {
  const payload = JSON.stringify({ title: mission.title, details: mission.details, kind: mission.kind, lat: mission.lat, lng: mission.lng });
  return btoa(String.fromCharCode(...new TextEncoder().encode(payload))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function importMission(): void {
  const match = location.hash.match(/^#mission=([A-Za-z0-9_-]{1,1800})$/);
  if (!match) return;
  try {
    const base64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const raw = data as Partial<Mission>;
    const imported = { ...raw, id: `shared-${match[1]}`, createdAt: new Date().toISOString(), done: false };
    if (!isMission(imported)) throw new Error('Invalid mission');
    if (!missions.some(m => m.id === imported.id)) {
      missions.unshift(imported);
      saveMissions();
      showToast('New mission received. Time to move.');
    }
    selectedId = imported.id;
    map.setView(visibleMapCenter([imported.lat, imported.lng], 15), 15);
    history.replaceState(null, '', location.pathname + location.search);
  } catch { showToast('That mission link could not be opened.'); }
}

async function shareMission(mission: Mission): Promise<void> {
  const url = `${location.origin}${location.pathname}#mission=${encodeMission(mission)}`;
  try {
    if (navigator.share) await navigator.share({ title: `Mission: ${mission.title}`, text: 'New side quest for you.', url });
    else { await navigator.clipboard.writeText(url); showToast('Mission link copied. Send it to your player.'); }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    showToast('Could not share. Try from a secure HTTPS page.');
  }
}

function openDialog(): void {
  form.reset();
  draftLocation = null;
  pinLabel.textContent = 'Tap the map to place your mission pin.';
  dialog.showModal();
  document.querySelector<HTMLInputElement>('#title-input')!.focus();
}

function closeDialog(): void {
  dialog.close();
  placingPin = false;
  document.body.classList.remove('pin-mode');
  if (draftMarker) { map.removeLayer(draftMarker); draftMarker = null; }
}

function startPinPlacement(): void {
  placingPin = true;
  dialog.close();
  document.body.classList.add('pin-mode');
  document.querySelector('.map-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast('Tap anywhere on the map to drop your pin.');
}

function cancelPinPlacement(): void {
  placingPin = false;
  document.body.classList.remove('pin-mode');
  dialog.showModal();
}

map.on('click', event => {
  if (!placingPin) return;
  draftLocation = event.latlng;
  if (draftMarker) map.removeLayer(draftMarker);
  draftMarker = L.marker(event.latlng, { icon: L.divIcon({ className: 'mission-marker-wrap', html: '<div class="mission-marker draft-marker"><span>+</span></div>', iconSize: [48, 58], iconAnchor: [24, 54] }) }).addTo(map);
  pinLabel.textContent = `${event.latlng.lat.toFixed(5)}, ${event.latlng.lng.toFixed(5)}`;
  placingPin = false;
  document.body.classList.remove('pin-mode');
  dialog.showModal();
});

map.on('moveend', () => {
  const center = map.getCenter();
  document.querySelector('#coordinate-copy')!.textContent = `${Math.abs(center.lat).toFixed(3)}° ${center.lat >= 0 ? 'N' : 'S'} / ${Math.abs(center.lng).toFixed(3)}° ${center.lng >= 0 ? 'E' : 'W'}`;
});

form.addEventListener('submit', event => {
  event.preventDefault();
  const title = document.querySelector<HTMLInputElement>('#title-input')!.value.trim();
  if (!title) return;
  if (!draftLocation) { showToast('Pick a destination on the map first.'); startPinPlacement(); return; }
  const data = new FormData(form);
  const mission: Mission = {
    id: crypto.randomUUID(), title,
    details: String(data.get('details') || '').trim(),
    kind: String(data.get('kind') || 'errand') as Kind,
    lat: draftLocation.lat, lng: draftLocation.lng,
    createdAt: new Date().toISOString(), done: false,
  };
  missions.push(mission);
  saveMissions(); closeDialog(); render(); selectMission(mission.id, true);
  showToast('MISSION POSTED. Share it with your player.');
});

document.querySelector('#new-mission')!.addEventListener('click', openDialog);
document.querySelector('#close-dialog')!.addEventListener('click', closeDialog);
document.querySelector('#cancel-dialog')!.addEventListener('click', closeDialog);
document.querySelector('#pick-location')!.addEventListener('click', startPinPlacement);
document.querySelector('#pin-cancel')!.addEventListener('click', cancelPinPlacement);
dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
document.querySelector('#zoom-in')!.addEventListener('click', () => map.zoomIn());
document.querySelector('#zoom-out')!.addEventListener('click', () => map.zoomOut());
document.querySelector('#locate-btn')!.addEventListener('click', () => {
  if (!navigator.geolocation) { showToast('Location is not available in this browser.'); return; }
  navigator.geolocation.getCurrentPosition(
    position => { map.flyTo(visibleMapCenter([position.coords.latitude, position.coords.longitude], 15), 15); showToast('You are on the map.'); },
    () => showToast('Location permission is off. You can still move the map.'),
    { enableHighAccuracy: false, timeout: 10000 },
  );
});

importMission();
render();
if (selectedId) requestAnimationFrame(() => document.querySelector('.mission-card.selected')?.scrollIntoView({ block: 'nearest' }));
