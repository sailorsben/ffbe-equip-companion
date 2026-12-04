"""Package the browser-only FFBE Equip Next companion and its recovery page."""

import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


PROJECT = Path(__file__).resolve().parent
LEGACY = PROJECT.parent / "ffbeEquip"
RECOVERY_REPO = PROJECT.parent / "ffbe-equip-recovery"
RECOVERY = RECOVERY_REPO / "docs"
OVERLAY = PROJECT / "legacy-overlay"
LEGACY_COMMIT = "c326b4f7919757615bd1112f58819aafb4adc20b"
RECOVERY_COMMIT = "3ea4df83d3dde38df07af97116e963806e4ff886"
DESTINATION = PROJECT / "dist"
PAGES = {
    "homepage.html": "Home",
    "builder.html": "Unit builder",
    "unitSearch.html": "Unit search",
    "encyclopedia.html": "Encyclopedia",
    "units.html": "My units",
    "inventory.html": "My gear",
    "espers.html": "My Espers",
    "builderHelp.html": None,
    "algorithm.html": None,
}
CLIENT_ASSETS = {"css", "js", "png", "jpg", "jpeg", "gif", "svg", "ico", "woff", "woff2", "ttf", "eot", "otf", "webp"}
PUBLIC_DATA = re.compile(
    r"(?:changes|data(?:_[a-z]{2})?|dataVersion|defaultBuilderEspers|esperBoards|espers|"
    r"itemEnchants|lastItemReleases|monsters|releasedUnits|unitSearch|"
    r"units(?:_[a-z]{2})?|unitsWithPassives(?:_[a-z]{2})?|visionCards)\.json$"
)


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Expected one legacy match for {old[:75]!r}")
    return text.replace(old, new, 1)


def replace_between(text, start, end, replacement):
    offset = text.index(start)
    limit = text.index(end, offset + len(start))
    return text[:offset] + replacement + text[limit:]


def public_source(path):
    if path.parts[0] in ("GL", "JP"):
        return len(path.parts) == 2 and bool(PUBLIC_DATA.fullmatch(path.name))
    if path.parts[0] in ("img", "css-img", "lib", "builder"):
        return path.suffix.removeprefix(".").lower() in CLIENT_ASSETS
    return len(path.parts) == 1 and path.name not in {
        "googleAnalytics.js", "contribute.js",
        "externalControl.js", "externalControlAPI.html",
    } and (path.name in PAGES or path.suffix in (".js", ".css"))


def copy_legacy(stage):
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "static"], cwd=LEGACY)
    paths = {Path(name).relative_to("static") for name in tracked.decode("utf-8").split("\0") if name}
    paths.update(path.relative_to(OVERLAY) for path in OVERLAY.rglob("*") if path.is_file())
    for relative in sorted(paths):
        if not public_source(relative):
            continue
        edited = OVERLAY / relative
        source = edited if edited.is_file() else LEGACY / "static" / relative
        if source.is_symlink():
            raise ValueError(f"Unexpected symlink in site sources: {relative}")
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)


def navigation(page):
    recovery = page == "/recover/"
    active_label = "Recover my saves" if recovery else PAGES[page]
    entries = [("/" if name == "homepage.html" else name, label)
               for name, label in PAGES.items() if label]
    entries += [("/recover/", "Recover my saves"), ("https://ffresonancecodex.com/", "Resonance Codex")]
    desktop = []
    mobile = []
    for href, label in entries:
        if recovery and href.endswith(".html"):
            href = f"/{href}"
        active = label == active_label
        attrs = f'href="{href}"'
        if not recovery and (href == "/" or href.endswith(".html")):
            attrs += f' data-internal-link="{href}"'
        if active and recovery:
            attrs += ' aria-current="page"'
        desktop.append(f'<a class="{"active" if active else ""}" {attrs}>{label}</a>')
        mobile.append(f'<li class="{"active" if active else ""}"><a {attrs}>{label}</a></li>')
    if recovery:
        return f'''<nav class="navigationMenu" aria-label="Site navigation">
                <div class="desktop">{' '.join(desktop)}</div>
                <details class="mobile">
                    <summary class="menuLogo" aria-label="Site menu">
                        <span class="glyphicon glyphicon-chevron-down" aria-hidden="true"></span>
                    </summary>
                    <ul class="dropdown-menu">{' '.join(mobile)}</ul>
                </details>
            </nav>'''
    return f'''<div class="navigationMenu">
                <div class="desktop">
                    <div class="menuLogo" onclick="window.location.href='/'" title="Return to homepage"></div>
                    {' '.join(desktop)}
                </div>
                <div class="mobile">
                    <div class="menuLogo dropdown-toggle" data-toggle="dropdown" aria-label="Site menu">
                        <span class="glyphicon glyphicon-chevron-down"></span>
                    </div>
                    <ul class="dropdown-menu">{' '.join(mobile)}</ul>
                </div>
            </div>
            '''


def adapt_html(stage):
    for page in PAGES:
        path = stage / page
        html = path.read_text(encoding="utf-8")
        html = re.sub(r"\s*<!-- Google tag \(gtag\.js\) -->\s*<script[^>]*>.*?</script>\s*<script>.*?</script>", "", html, flags=re.S)
        html = re.sub(r'\s*<script src="googleAnalytics\.js"></script>', "", html)
        html = html.replace('https://discord.gg/KTeaq525tR', 'https://discord.gg/HNjsPESKvW')
        html = html.replace('Chat on FFBE Equip discord server', 'Join the Resonance Codex Discord')
        html = html.replace('https://patreon.com/ffbeequipnext', 'https://www.patreon.com/cw/ffbeequipnext')
        html = html.replace('https://www.paypal.me/ffbeequipnext', 'https://www.paypal.com/paypalme/ffbeequipnext')
        html = html.replace('Please consider donating to our Patreon!', 'Support on Patreon')
        html = html.replace('Donate via PayPal!', 'Support via PayPal')
        if PAGES[page]:
            html = replace_once(html, '</head>', '''    <link rel="stylesheet" href="/companion-art.css">
        <script src="https://accounts.google.com/gsi/client" async></script>
        <script type="module" src="/companion-login.mjs"></script>
    </head>''')
            html = replace_between(
                html, '<div id="inventoryDiv"', '<div class="navigationMenu">',
                '''<div class="companion-google-login" data-state="guest">
                    <span id="companion-login-status" class="sr-only" role="status"></span>
                    <span class="companion-login-summary" aria-hidden="true">
                        <span id="companion-login-summary">Drive connected</span>
                    </span>
                    <button type="button" id="companion-login" aria-label="Sign in with Google" disabled>
                        <picture>
                            <source media="(max-width: 720px)" srcset="/google-sign-in-compact.png">
                            <img src="/google-sign-in.png" alt="">
                        </picture>
                        <span class="companion-login-label"></span>
                    </button>
                </div>
            </div>
            ''',
            )
            html = replace_between(html, '<div class="navigationMenu">', '<div class="headerTopButtons">', navigation(page))
        if page in {"units.html", "inventory.html", "espers.html"}:
            html = html.replace('<script src="/clientConfig"></script>', '')
            html = re.sub(r'<li><a[^>]+onclick="showPublicUnitCollectionLink\(\)"[^>]*>.*?</a></li>', '', html)
            html = html.replace('<div id="loginMessage"', '<p class="text-muted">Collection edits are saved in this browser. Your original Google Drive files stay unchanged.</p>\n            <div id="loginMessage"')
        if page == "homepage.html":
            html = replace_once(html, 'Find the best equipments for your units', 'Find the best equipment for your units')
            start = html.index('<div class="mainmenu-button img-homepage-button" data-internal-link="inventory.html">')
            outer = html.rfind('<div class="mainmenu-content-line">', 0, start)
            end = html.index('<div class="layer-1 img-homepage-background-1">', start)
            html = html[:outer] + '''<div class="mainmenu-content-line">
                        <a class="mainmenu-button img-homepage-button recovery-tile" href="/recover/">
                            <div class="mainmenu-title">Recover my saves</div>
                            <i class="mainmenu-illustration img img-banner-Rain"></i>
                        </a>
                    </div>
                </div>
                ''' + html[end:]
        if page == "builder.html":
            html = replace_once(html, '<script src="/clientConfig"></script>', '<script src="/companion-config.js"></script>')
            html = replace_between(html, '<li>\n                                                <a class="buildLink link"',
                                   '<li>\n                                                <a class="buildAsText link"',
                                   '''<li>
                                                <a class="link" onclick="downloadCompanionBuild()">
                                                    <span class="glyphicon glyphicon-download-alt"></span> Download build JSON
                                                </a>
                                            </li>
                                            ''')
            html = replace_once(html, '<script src="builder.js"></script>', '<script src="builder.js"></script>\n        <script src="companion-build.js"></script>')
            html = html.replace('Only available when logged in.', 'This option requires a loaded inventory.')
            html = replace_between(html, '                            <div id="saveTeamButton"',
                                   '                            <div id="openSavedTeamsButton"', '')
            html = replace_once(html, '<div id="openSavedTeamsButton" class="btn" onclick="showSavedTeams()" title="Show saved teams list"><span class="fas fa-list"></span></div>',
                                '<button id="openSavedTeamsButton" type="button" class="btn btn-default btn-sm" onclick="showSavedTeams()">Open saved teams</button>')
            html = replace_between(html, '<h5>Why log in ?', '\n                </div>\n                <div class="footerButtons">',
                                   '<p>Log in with Google to use your Drive inventory and open saved teams on this browser. Sign out to remove your saved copy from this device. '
                                   'Use <a href="/recover/">Recover my saves</a> to download your files.</p>')
        path.write_text(html, encoding="utf-8")
    (stage / "homepage.html").replace(stage / "index.html")


def adapt_runtime(stage):
    common = stage / "common.js"
    source = common.read_text(encoding="utf-8")
    source = replace_between(
        source, '    if ((window.location.href.indexOf("&o")', '    $(\'.dropdown-submenu a.test\')',
        '''    notLoaded();
    getStaticData("itemEnchants", false, function(result) {
        itemEnchantments = result;
    });
''',
    )
    source = replace_once(source, '        startPage();', '''        startPage();
        window.companionPageStarted = true;
        document.dispatchEvent(new Event("companion-page-started"));''')
    source = replace_once(source, '"https://www.ffbeequipnext.com/espers.html?server="',
                          'window.location.origin + "/espers.html?server="')
    common.write_text(source, encoding="utf-8")

    builder = stage / "builder.js"
    source = builder.read_text(encoding="utf-8")
    source = replace_once(
        source, '$.get(`/${server}/unit/${unitId}`, function(result) {',
        '''const bucket = Number(String(unitId).slice(-4)) % 64;
            $.get(`/${server}/unit-skills/${bucket}.json`, function(skills) {
                const result = skills[unitId];
                if (!result) {
                    Modal.showMessage("Unit unavailable", "This unit's skills are missing from the archived data.");
                    return;
                }''',
    )
    source = replace_once(source, '        ownedUnits = result;\n        await onEquipmentsChange();',
                          '        window.companionGuestUnits = result;\n        if (!window.companionProfileLoaded) ownedUnits = result;\n        await onEquipmentsChange();')
    source = replace_between(source, 'function updateSavedTeamPanelVisibility() {', 'function onGoalChange()',
                             '''function updateSavedTeamPanelVisibility() {
    $("#savedTeamPanel").toggleClass("hidden", !savedBuilds?.teams.length);
}

''')
    source = replace_between(source, 'function getSavedBuilds(callback) {', 'function saveTeam(name = null)',
                             '''function getSavedBuilds(callback) {
    callback(savedBuilds || {teams: []});
}

''')
    source = replace_once(source, '''        html += '<div class="name">' + savedBuilds.teams[i].name + '</div><div class="team">';''',
                          '''        html += '<div class="name">' + $('<div>').text(savedBuilds.teams[i].name).html() + '</div><div class="team">';''')
    source = replace_once(source, "savedBuilds.teams[i].team.units[j].id +", "String(savedBuilds.teams[i].team.units[j].id).replace(/[^0-9]/g, '') +")
    source = replace_once(source, """            '<div class="btn" onclick="loadSavedTeam(' + i + ');" title="Load this team, to modify it">Load</div>' +
            '<div class="btn" onclick="deleteSavedTeam(' + i + ')" title="Delete this team"><span class="glyphicon glyphicon-remove"></span>' +
            '</div></div></div>'""",
                          '''            '<button type="button" class="btn btn-default" onclick="loadSavedTeam(' + i + ');">Load</button>' +
            '</div></div>';''')
    source = replace_once(source, '''            '<div class="btn" onclick="importSavedTeam(' + i + ');" title="Add this team to your current team">Import</div>' +''',
                          '''            '<button type="button" class="btn btn-default" onclick="importSavedTeam(' + i + ');">Import</button>' +''')
    builder.write_text(source, encoding="utf-8")

    units = stage / "units.js"
    source = units.read_text(encoding="utf-8")
    source = replace_between(source, "function markSaveNeeded()", "function savePublicLink(", '''function markSaveNeeded() {
    saveUserData(true, true, false, true);
}

''')
    source = replace_between(source, "        if (window.location.hash.length > 1 && isLinkId", "            prepareData();",
                             "        if (itemInventory && ownedUnits) {\n")
    source = re.sub(r'    if \(window.location.hash.length > 1 && isLinkId.*?\n    }\n', '', source, count=1, flags=re.S)
    units.write_text(source, encoding="utf-8")

    inventory = stage / "inventory.js"
    source = inventory.read_text(encoding="utf-8")
    source = replace_once(source, "    if (data) {\n        prepareData();",
                          "    if (data && units && visionCards) {\n        prepareData();")
    source = replace_once(source, "saveTimeout = setTimeout(saveUserData,3000, true, mustSaveUnits, false);",
                          "saveUserData(true, mustSaveUnits, false);")
    inventory.write_text(source, encoding="utf-8")

    espers = stage / "espers.js"
    source = espers.read_text(encoding="utf-8")
    source = replace_once(source, "saveTimeout = setTimeout(saveUserData,3000, false, false, true);",
                          "saveUserData(false, false, true);")
    espers.write_text(source, encoding="utf-8")

    search = stage / "unitSearch.js"
    source = search.read_text(encoding="utf-8")
    source = replace_once(source, 'getStaticData("unitsWithSkill", false, function(result) {',
                          'getCompanionSearchSkills(function(result) {')
    source += '''

function getCompanionSearchSkills(callback) {
    const base = `/${server}/unit-search-skills-`;
    Promise.all([$.getJSON(`${base}0.json`), $.getJSON(`${base}1.json`)])
        .then(([first, second]) => callback(Object.assign(first, second)))
        .catch(() => Modal.showMessage("Unit search data unavailable", "Reload the page to try again."));
}
'''
    search.write_text(source, encoding="utf-8")


def write_skills(stage):
    for region in ("GL", "JP"):
        source = LEGACY / "static" / region / "unitsWithSkill.json"
        units = json.loads(source.read_text(encoding="utf-8-sig"))
        buckets = [{} for _ in range(64)]
        for unit_id, data in units.items():
            buckets[int(unit_id[-4:]) % len(buckets)][unit_id] = data
        dest = stage / region / "unit-skills"
        dest.mkdir()
        for index, bucket in enumerate(buckets):
            (dest / f"{index}.json").write_text(json.dumps(bucket, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        entries = list(units.items())
        for index in range(2):
            search_data = dict(entries[index::2])
            (stage / region / f"unit-search-skills-{index}.json").write_text(
                json.dumps(search_data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
            )
        print(f"{region}: published {len(units)} unit skill records in {len(buckets)} assets", flush=True)


def copy_recovery(stage):
    folder = stage / "recover"
    folder.mkdir()
    for name in ("app.mjs", "config.mjs", "drive.mjs", "vendor/LICENSE", "vendor/esm/browser.mjs"):
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(RECOVERY / name, target)
    drive = folder / "drive.mjs"
    source = drive.read_text(encoding="utf-8")
    source = replace_once(source, "espers|settings|savedTeams", "espers|settings|savedTeams|consumables")
    source = replace_once(source, 'settings: "Settings"', 'consumables: "Consumables", settings: "Settings"')
    drive.write_text(source, encoding="utf-8")
    app = folder / "app.mjs"
    app.write_text(replace_once(app.read_text(encoding="utf-8"), 'button.type = "button";',
                                'button.type = "button";\n    button.className = "btn btn-default btn-sm";'), encoding="utf-8")
    template = (PROJECT / "recovery-page.html").read_text(encoding="utf-8")
    template = replace_once(template, "<!-- navigation -->", navigation("/recover/"))
    for page, title in (("index.html", "Recover My Saves"), ("privacy.html", "Recovery Privacy")):
        source = (RECOVERY / page).read_text(encoding="utf-8")
        section = re.search(r'<section\b.*?</section>', source, re.S)[0]
        section = replace_once(section, 'class="panel"', 'class="panel panel-default"')
        if page == "index.html":
            section = replace_once(section, 'class="panel-header"', 'class="panel-heading"')
            section = replace_once(section, 'id="drive-title"', 'class="panel-title" id="drive-title"')
            section = replace_once(section, 'class="primary"', 'class="btn btn-primary"')
            section = replace_once(section, 'id="download-all"', 'class="btn btn-primary btn-sm" id="download-all"')
            section = replace_once(section, '</header>', '</header>\n      <div class="panel-body">')
            intro = re.search(r'<h1>Recover My Saves</h1>\s*(<p>.*?</p>)', source)[1]
        else:
            intro = ""
            section = section.replace(' sends no save files to the maintainer or to GitHub.', ' sends no save files to the maintainer or site host.')
            section = section.replace('GitHub hosts the page', 'Cloudflare hosts the page')
            section = section.replace('aria-label="Recovery privacy policy">', 'aria-label="Recovery privacy policy">\n      <div class="panel-body">')
        section = replace_once(section, '</section>', '  </div>\n    </section>')
        html = template.replace("<!-- title -->", title)
        html = replace_once(html, "<!-- content -->", f"{intro}\n    {section}" if intro else section)
        scripts = ('<script src="https://accounts.google.com/gsi/client" async></script>\n'
                   '  <script src="./app.mjs" type="module"></script>') if page == "index.html" else ""
        html = replace_once(html, "<!-- recovery scripts -->", scripts)
        link = '<a class="buttonLink" href="./privacy.html">Privacy</a>' if page == "index.html" else '<a class="buttonLink" href="./">Back to Recover My Saves</a>'
        html = replace_once(html, "<!-- recovery link -->", link)
        (folder / page).write_text(html, encoding="utf-8")


def verify_inputs():
    for repo, commit in ((LEGACY, LEGACY_COMMIT), (RECOVERY_REPO, RECOVERY_COMMIT)):
        actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
        if actual != commit:
            raise ValueError(f"{repo.name} must be checked out at {commit}.")
    dirty_legacy = subprocess.check_output(["git", "diff", "--name-only", "HEAD", "--", "static", "LICENSE"], cwd=LEGACY, text=True).splitlines()
    for path in dirty_legacy:
        if not path.startswith("static/") or not (OVERLAY / path.removeprefix("static/")).is_file():
            raise ValueError(f"A build input has unpinned changes: {path}")
    if subprocess.check_output(["git", "status", "--porcelain", "--", "docs"], cwd=RECOVERY_REPO).strip():
        raise ValueError("The recovery checkout has uncommitted public assets.")


def main():
    verify_inputs()
    with tempfile.TemporaryDirectory(prefix=".stage-", dir=PROJECT) as tmp:
        stage = Path(tmp) / "site"
        stage.mkdir()
        copy_legacy(stage)
        adapt_html(stage)
        adapt_runtime(stage)
        write_skills(stage)
        copy_recovery(stage)
        for path in (PROJECT / "assets").iterdir():
            shutil.copyfile(path, stage / path.name)
        shutil.copyfile(LEGACY / "LICENSE", stage / "LICENSE.txt")
        files = [path for path in stage.rglob("*") if path.is_file()]
        if len(files) > 20000 or any(path.stat().st_size > 25 * 1024**2 for path in files):
            raise ValueError("The generated site exceeds the configured Cloudflare static asset limits.")
        if DESTINATION.exists():
            if DESTINATION.is_symlink() or DESTINATION.resolve().parent != PROJECT:
                raise ValueError("The generated dist directory must be owned by the companion project.")
            DESTINATION.rename(Path(tmp) / "previous")
        stage.rename(DESTINATION)
        print(f"Packaged {len(files):,} assets in {DESTINATION}", flush=True)


if __name__ == "__main__":
    main()
