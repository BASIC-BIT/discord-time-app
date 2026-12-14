# <img src="public/hammer.svg" alt="" width="36" height="36"> HammerOverlay

Type `5pm`, press **Enter**, and paste the timestamp into Discord. Everyone sees their local time.

**[Open in your browser](https://hammeroverlay.basicbit.net/)** · **[Download for Windows](https://github.com/BASIC-BIT/discord-time-app/releases/latest)**

[![The web converter shows 7 PM in Indianapolis as 4 PM in Los Angeles and 9 AM the next day in Tokyo.](docs/screenshots/web.png)](https://hammeroverlay.basicbit.net/)

## Windows shortcut

Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>H</kbd> to open HammerOverlay. Type a time like `Friday at 8pm Pacific` or `in 30 minutes`.

- Use <kbd>↑</kbd> or <kbd>↓</kbd> to choose a format.
- Press <kbd>Enter</kbd> to copy, then <kbd>Ctrl</kbd> + <kbd>V</kbd> to paste in Discord.
- Press <kbd>Esc</kbd> to close the overlay.

Use the calendar to pick a date and time. In the Windows app, you can edit results before copying them.

## Privacy

The browser converter works without an account. If it can’t parse a time locally, it can send unfinished text to Convex and OpenAI when you pause. To keep your text on this device, [turn off cloud parsing before typing](https://hammeroverlay.basicbit.net/privacy.html#browser).

On Windows, you can use cloud fallback as a guest. The app may ask you to sign in if guest access is unavailable or you reach a guest limit.

To keep Windows parsing local, open **Settings**, uncheck **Use cloud AI fallback** (Convex and OpenAI) and **Enable SLM parsing** (RunPod), then save. [Privacy policy](https://hammeroverlay.basicbit.net/privacy.html)

## Development

On Windows, install Node.js 24 and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Run these commands from the repository root.

```powershell
npm ci
npm ci --prefix api
npm run dev:desktop
```

The launcher starts the local API on `127.0.0.1:8858` and opens the Tauri app. For cloud parsing, follow the [development setup](docs/development.md).

The website lives on the [gh-pages branch](https://github.com/BASIC-BIT/discord-time-app/tree/gh-pages).

[Desktop tests](docs/linux-desktop-testing.md) · [Windows smoke checks](docs/manual-picker-windows-smoke.md) · [Parser evaluations](docs/temporal-evals.md) · [Updater](docs/UPDATER.md)

## License

HammerOverlay desktop source is licensed under the [MIT License](https://opensource.org/license/mit).
