import { downloadSave, listSaves } from './recover/drive.mjs';

const decoder = new TextDecoder();
const renamedItems = {
    'Blade Mastery': '504201670',
    'Zwill Crossblade': '1100000083',
    'Zwill Crossblade (FFT)': '301002000',
    'Imperial Helm (Item)': '404001100',
    'Defender (FFT)': '303002400',
    'Save the Queen': '303001400',
};

function record(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

export async function readDriveProfile(accessToken, expiresIn) {
    const files = (await listSaves(accessToken)).filter(file => file.downloadName === file.name);
    const saves = await Promise.all(files.map(async file => {
        const [kind, region] = file.name.slice(0, -5).split('_');
        const document = JSON.parse(decoder.decode(await downloadSave(file, accessToken)));
        if (!record(document)) {
            throw new SyntaxError('Unexpected Equip Next save format');
        }
        return { region, kind, document };
    }));

    const regions = { GL: {}, JP: {} };
    for (const { region, kind, document } of saves) {
        regions[region][kind] = document;
    }
    const sessionSeconds = Math.min(Number(expiresIn) || 3600, 3600);
    return { regions, expiresAt: Date.now() + sessionSeconds * 1000 };
}

export function normalizeLegacyProfile(saves, { items = [], unitCatalog = {} } = {}) {
    let inventory = saves.itemInventory ?? null;
    if (inventory?.version < 2) {
        const ids = new Map(items.map(item => [item.name, item.id]));
        for (const [name, id] of Object.entries(renamedItems)) ids.set(name, id);
        inventory = Object.fromEntries(Object.entries(inventory).map(([key, value]) => [ids.get(key) ?? key, value]));
    }
    if (inventory?.version < 3 && inventory['303003500']) {
        inventory = { ...inventory, '303001400': inventory['303003500'] };
        delete inventory['303003500'];
    }
    const units = Object.fromEntries(Object.entries(saves.units ?? {})
        .filter(([id, unit]) => /^\d+$/.test(id) && (record(unit) || typeof unit === 'number'))
        .map(([id, unit]) => [id, typeof unit === 'number' ? { number: unit, farmable: 0 } : unit]));
    if (saves.units?.version === 3) {
        for (const [id, unit] of Object.entries(unitCatalog)) {
            const maxRarityId = id.slice(0, -1) + unit.max_rarity;
            if (maxRarityId !== id && units[maxRarityId] && !units[id]) {
                units[id] = units[maxRarityId];
                delete units[maxRarityId];
            }
        }
    }
    const espers = Object.fromEntries(Object.entries(saves.espers ?? {})
        .filter(([, esper]) => record(esper) && /^[\p{L}\d ._-]+$/u.test(esper.name ?? ''))
        .map(([id, esper]) => [id, esper.esperStatsBonus && !esper.esperStatsBonus.all
            ? { ...esper, esperStatsBonus: { all: esper.esperStatsBonus } }
            : esper]));
    const teams = Array.isArray(saves.savedTeams?.teams) ? saves.savedTeams.teams.filter(entry =>
        record(entry) && typeof entry.name === 'string' && Array.isArray(entry.team?.units) &&
        entry.team.units.every(unit => record(unit) && /^\d+$/.test(String(unit.id)))
    ) : [];
    return {
        inventory,
        units,
        espers,
        settings: saves.settings ?? {},
        teams: { teams },
    };
}
