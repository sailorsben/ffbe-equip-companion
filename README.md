# FFBE Equip Next companion

The companion runs on a dedicated Cloudflare Workers static-assets deployment at [equip.ffresonancecodex.com](https://equip.ffresonancecodex.com/).

The builder, unit search, encyclopedia, and artwork come from the original FFBE Equip Next checkout. The optimizer changes used by this release are pinned in `legacy-overlay/`. The build keeps the site's original paths and generates small static unit-skill files for both game regions.

Clone [FFBE Equip Next](https://github.com/sailorsben/ffbeEquip) as `ffbeEquip` and [the recovery page](https://github.com/sailorsben/ffbe-equip-recovery) as `ffbe-equip-recovery` next to this directory. Check out the commits declared in `build.py` and run `python build.py`. Deploy the generated `dist/` with `wrangler deploy --config wrangler.jsonc` from this directory.

Recovery uses the original FFBE Equip Next Google project. The companion and GitHub Pages origins share the browser OAuth client. The companion also exports a current party as JSON. It runs without the old Node or Firebase backend.
