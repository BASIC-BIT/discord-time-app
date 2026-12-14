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

No account required. The browser handles simple times locally. If it needs help, it sends your text to Convex and OpenAI after you pause typing. Uncheck **Cloud parsing** before typing to keep text on your device.

In the Windows app, turning off **Use cloud AI fallback** stops requests to Convex and OpenAI. To keep text local, also uncheck **Enable SLM parsing** for RunPod and save your settings. [Privacy policy](https://hammeroverlay.basicbit.net/privacy.html)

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
