import { CLIENT_ID } from './recover/config.mjs';
import { DriveError, SCOPE } from './recover/drive.mjs';
import { normalizeLegacyProfile, readDriveProfile } from './companion-profile.mjs';

const storageKey = 'ffbe-equip-companion-drive';
const button = document.querySelector('#companion-login');
const control = button.closest('.companion-google-login');
const buttonLabel = button.querySelector('.companion-login-label');
const summary = document.querySelector('#companion-login-summary');
const status = document.querySelector('#companion-login-status');
const builder = location.pathname === '/builder.html';
const collectionPage = ['/units.html', '/inventory.html', '/espers.html'].includes(location.pathname);
let profile = restoreProfile();
let tokenClient;
let busy = false;

const pageStarted = window.companionPageStarted ? Promise.resolve() : new Promise(resolve => {
    document.addEventListener('companion-page-started', resolve, { once: true });
});
const pageReady = pageStarted.then(() => builder ? new Promise(resolve => {
    window.registerWaitingCallback(['data', 'unitsWithPassives', 'defaultBuilderEspers'], resolve);
}) : undefined);

function storeProfile(next, persistent = false) {
    try {
        if (next) localStorage.setItem(storageKey, JSON.stringify(next));
        else localStorage.removeItem(storageKey);
        sessionStorage.removeItem(storageKey);
        return true;
    } catch {
        if (persistent) return false;
        try {
            if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
            else sessionStorage.removeItem(storageKey);
        } catch {
            // Storage can be unavailable in a restricted browser.
        }
    }
}

function restoreProfile() {
    try {
        const cached = JSON.parse(sessionStorage.getItem(storageKey) ?? localStorage.getItem(storageKey));
        if (cached?.regions?.GL && cached.regions.JP) return cached;
    } catch {
        // Ignore unreadable snapshots.
    }
    return null;
}

function showStatus(message, showDialog = false) {
    status.textContent = message;
    button.title = message;
    if (showDialog && typeof Modal !== 'undefined') {
        Modal.showMessage('Google login', message);
    }
}

function refreshButton() {
    const label = busy ? 'Connecting…' : profile ? 'Sign out' : 'Sign in with Google';
    control.dataset.state = busy ? 'connecting' : profile ? 'connected' : 'guest';
    buttonLabel.textContent = label;
    button.setAttribute('aria-label', label);
    button.disabled = busy || (!profile && !tokenClient);
    if (!profile) summary.textContent = 'Drive connected';
}

function updateBuilder(collection) {
    const items = document.querySelector('.equipments select');
    window.dataStorage.itemInventory = collection?.inventory ?? null;
    if (collection?.inventory) {
        window.inventoryLoaded();
    } else {
        items.querySelector('option[value=owned]').disabled = true;
        items.querySelector('option[value=ownedAvailableForExpedition]').disabled = true;
        if (items.value === 'owned' || items.value === 'ownedAvailableForExpedition') {
            items.value = 'all';
        }
        document.querySelector('.panel.paramChallenge')?.classList.add('hidden');
        window.onEquipmentsChange();
    }
    window.currentSavedBuildIndex = -1;
    document.querySelector('.savedTeamName').textContent = 'Saved teams';
    window.updateSavedTeamPanelVisibility();
}

async function archivedData(region, name) {
    const response = await fetch(`/${region}/${name}.json`);
    if (!response.ok) throw new Error('Equip data unavailable');
    return response.json();
}

if (collectionPage) {
    window.saveUserData = (inventory, units, espers, consumables) => {
        if (!profile) return;
        clearTimeout(window.saveTimeout);
        const region = window.server === 'JP' ? 'JP' : 'GL';
        const next = structuredClone(profile);
        const saves = next.regions[region];
        if (inventory) saves.itemInventory = window.itemInventory;
        if (units) saves.units = window.ownedUnits;
        if (espers) saves.espers = window.ownedEspers;
        if (consumables) saves.consumables = window.ownedConsumables;
        if (storeProfile(next, true)) {
            profile = next;
            window.saveNeeded = false;
            window.updateUnitAndItemCount();
            $.notify('Saved in this browser', 'success');
        } else {
            window.saveNeeded = true;
            $.notify('This browser could not save your collection changes.', 'error');
        }
    };
}

async function applyProfile(notify = false) {
    await pageReady;
    const activeProfile = profile;
    const region = window.server === 'JP' ? 'JP' : 'GL';
    const saves = profile?.regions[region];
    const hasSaves = saves && Object.keys(saves).length > 0;
    const [items, unitCatalog] = await Promise.all([
        saves?.itemInventory?.version < 2 ? archivedData(region, 'data') : undefined,
        saves?.units?.version === 3 ? archivedData(region, 'units') : undefined,
    ]);
    if (profile !== activeProfile) return;
    const collection = hasSaves ? normalizeLegacyProfile(saves, { items, unitCatalog }) : null;
    if (location.pathname === '/espers.html' && window.linkMode) {
        if (profile) showStatus('Viewing a shared Esper build.');
        return;
    }
    window.companionProfileLoaded = !!collection;
    window.itemInventory = collection?.inventory ?? null;
    window.ownedUnits = collection?.units ?? (builder ? window.companionGuestUnits ?? {} : null);
    window.actuallyOwnedUnits = collection?.units ?? null;
    window.ownedEspers = collection?.espers ?? null;
    window.userSettings = collection?.settings ?? null;
    window.savedBuilds = collection?.teams ?? null;

    if (collectionPage) {
        if (profile) {
            window.itemInventory ??= { version: 3 };
            window.itemInventory.version = 3;
            window.itemInventory.enchantments ??= {};
            window.itemInventory.visionCardsLevels ??= {};
            window.ownedUnits ??= {};
            window.ownedEspers ??= {};
            window.ownedConsumables = saves?.consumables ?? {};
            window.inventoryLoaded();
        } else {
            window.logged = false;
            window.notLoaded();
        }
    } else if (builder) {
        updateBuilder(collection);
    } else {
        const filter = document.querySelector('#onlyShowOwnedItemsDiv, #onlyShowOwnedUnitsDiv');
        if (filter) {
            const available = filter.id === 'onlyShowOwnedItemsDiv' ? !!collection?.inventory : !!saves?.units;
            filter.classList.toggle('hidden', !available);
            if (!available) {
                const input = filter.querySelector('input');
                if (input) input.checked = false;
            }
            if (window.data) window.update();
        }
    }

    if (profile) {
        const label = region === 'JP' ? 'Japan' : 'Global';
        summary.textContent = hasSaves ? 'Saves loaded' : 'No saves found';
        showStatus(hasSaves ? `${label} saves loaded from Google Drive.` : `No ${label} saves found for this account.`, notify && !hasSaves);
    } else {
        showStatus('Sign in to load your FFBE Equip Next saves.');
    }
}

async function onToken(response) {
    try {
        const oauth = globalThis.google.accounts.oauth2;
        if (response.error || !response.access_token || !oauth.hasGrantedAllScopes(response, SCOPE)) {
            showStatus('Google did not grant access to the Equip Next app folder. Try signing in again.', true);
            return;
        }
        profile = await readDriveProfile(response.access_token, response.expires_in);
        storeProfile(profile);
        await applyProfile(true);
    } catch (error) {
        profile = null;
        storeProfile(null);
        showStatus(error instanceof DriveError && error.status === 403
            ? 'Google Drive denied access to the Equip Next app folder.'
            : error instanceof SyntaxError ? 'One of your saves could not be read. You can download files individually from Recover My Saves.'
            : 'Your Google Drive saves could not load. Try signing in again.', true);
    } finally {
        busy = false;
        refreshButton();
    }
}

function initializeGoogle() {
    const oauth = globalThis.google?.accounts?.oauth2;
    if (!oauth || !CLIENT_ID) {
        if (!profile) showStatus('Google login is unavailable. Refresh this page to try again.');
        return;
    }
    tokenClient = oauth.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPE,
        include_granted_scopes: false,
        callback: onToken,
        error_callback: ({ type }) => {
            busy = false;
            refreshButton();
            showStatus(type === 'popup_closed' ? 'Google login was closed. Try again when ready.' : 'Google login did not open. Allow pop-ups and try again.', true);
        },
    });
    refreshButton();
}

button.addEventListener('click', () => {
    if (profile) {
        profile = null;
        storeProfile(null);
        refreshButton();
        if (collectionPage) location.reload();
        else void applyProfile();
        return;
    }
    busy = true;
    refreshButton();
    showStatus('Connecting to Google Drive…');
    try {
        tokenClient.requestAccessToken({ prompt: 'select_account' });
    } catch {
        busy = false;
        refreshButton();
        showStatus('Google login could not start. Refresh the page to try again.', true);
    }
});

refreshButton();
function applyCachedProfile() {
    applyProfile().catch(() => {
        profile = null;
        storeProfile(null);
        refreshButton();
        showStatus('Your Google Drive saves could not load. Try signing in again.', true);
    });
}
if (profile) {
    storeProfile(profile);
    applyCachedProfile();
}
window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    const restored = restoreProfile();
    if (profile?.expiresAt === restored?.expiresAt) return;
    profile = restored;
    refreshButton();
    applyCachedProfile();
});
window.addEventListener('storage', event => {
    if (event.key !== storageKey || busy) return;
    profile = restoreProfile();
    refreshButton();
    applyCachedProfile();
});
if (document.readyState === 'complete' || globalThis.google?.accounts?.oauth2) {
    initializeGoogle();
} else {
    window.addEventListener('load', initializeGoogle, { once: true });
}
