function downloadCompanionBuild() {
    const party = getStateHash(false);
    if (!party.units.length) {
        Modal.showMessage("No build to download", "Select a unit first.");
        return;
    }
    const data = new Blob([JSON.stringify(party, null, 2)], { type: "application/json" });
    saveAs(data, `ffbe-equip-build-${server}.json`);
}
