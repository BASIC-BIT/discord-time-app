# HammerOverlay website

GitHub Pages serves this branch at [hammeroverlay.basicbit.net](https://hammeroverlay.basicbit.net/). The files at the root run as published. Leave `CNAME` and `.nojekyll` in place.

## Local checks

Use Node 22 or newer and a checkout that contains the desktop v0.1.12 commit. On a shallow checkout, fetch that tag first.

```sh
npm ci
npm run build
npm test
npx playwright install chromium firefox webkit
npm run test:browser
node tools/preview.mjs
```

The preview serves the site at [127.0.0.1:4176](http://127.0.0.1:4176/). The browser suite uses its own loopback port and intercepts all outside requests. It never calls the paid parser. Manual previews use the production guest allowance for unrecognized text after a typing pause. Uncheck **Cloud parsing** to work locally.

## How the converter works

- Exact clock and calendar expressions, Discord tokens, formatting, and manual date selection run in the browser. The picker and time-zone resolver come from the Windows source pinned in [tools/calendar.mjs](tools/calendar.mjs). When updating the pin, check that the time-zone rules, epoch bounds, format order and tests still agree with the app. Commit the rebuilt module and licenses with the change.
- [tools/holidays.mjs](tools/holidays.mjs) precomputes unambiguous, annual calendar entries for 2026–2031 from the same holiday package and parser version as the desktop release. Regenerate the window when updating that dependency and before 2031. Keep the generated data separate from the app code, with [its attribution and license](lib/holiday-license.txt). A missing name, a time zone shared by several regions, or an unsupported year falls through to the regular smart parsing offer.
- Cloud parsing is on by default. For unresolved text, the site waits 600 ms after the last edit. Enter only copies a resolved time or focuses a choice. It uses the public Convex guest action. The browser checks that guest access is enabled before sending text. It only accepts verified answers or a choice made by the user. Typing or switching to the calendar cancels the pending browser request and prevents a late response from replacing edits. Work already running on the server can still finish.
- The Windows download checks the latest GitHub release on click. If a matching x64 MSI is unavailable, the link opens the releases page. Check the installer FAQ and screenshot when releasing new desktop versions, especially if the publisher certificate changes.
- The Windows screenshot comes from an installed v0.1.12 MSI. The two clocks use SVG and the browser’s time zone data. The social preview is a screenshot of the site. The site serves its own fonts, Sora and DM Sans from Fontsource, with their licenses in [assets](assets/).

After publishing, check the Pages build commit and the served assets. Verify a keyboard copy, a calendar edit, a time-zone conversion, a signed-out cloud request, and the release link in the deployed site.
