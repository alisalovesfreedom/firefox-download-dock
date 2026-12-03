# Firefox Download Dock

A lightweight, native `userChromeJS` widget for Firefox that integrates **yt-dlp** and **aria2c** directly into the vertical sidebar. No heavy browser extensions or background native-messaging daemons required.

![Download Dock Overview](screenshots/01-overview.png)

## ✨ Features

* **Two-Button Sidebar Dock:** Compact `yt-dlp` (red) and `aria2c` (blue) buttons docked at the bottom of Firefox's vertical sidebar with SVG border progress indicators.
* **Automatic Download Interception:** Seamlessly captures standard HTTP/HTTPS/FTP downloads from Firefox and routes them to `aria2c` (up to 16 threads), preserving `Cookies`, `User-Agent`, and `Referer`.
* **YouTube Ready:** Automatically passes Firefox profile cookies (`--cookies-from-browser`) to `yt-dlp` to bypass bot checks, plus built-in presets for video quality and MP3 audio with cropped square thumbnails.
* **Batch Downloads:** Paste multiple URLs separated by spaces to queue them simultaneously.
* **Live Terminal Log:** Monitor real-time `stdout/stderr` output in a dedicated dark-themed browser tab (sensitive cookie headers are automatically masked).
* **Process Control:** Pause (graceful kill with resume support), retry, or cancel active jobs directly from the popup panel.

## 📸 Screenshots

| Sidebar Dock | yt-dlp Active Job | aria2c Settings & Interception |
| :---: | :---: | :---: |
| ![Dock](screenshots/02-dock-idle.png) | ![yt-dlp](screenshots/03-yt-running.png) | ![aria2c](screenshots/04-aria2c-panel.png) |

## 🛠️ Prerequisites

1. **Linux / macOS** (uses `/usr/bin/` fallback and POSIX paths).
2. **Firefox** with **Vertical Tabs** enabled (`sidebar.revamp = true`).
3. A **userChromeJS loader** installed in Firefox (e.g., [fx-autoconfig](https://github.com)).
4. Installed CLI tools:
   ```bash
   # Arch Linux
   sudo pacman -S yt-dlp ffmpeg aria2

   # Debian / Ubuntu
   sudo apt install yt-dlp ffmpeg aria2
   ```

## 🚀 Installation

1. Download `download-dock.uc.js` from this repository.
2. Place it into your Firefox profile's `chrome/JS/` directory (path depends on your `userChromeJS` loader).
3. Clear startup cache (`about:support` → **Clear startup cache...**) and restart Firefox.

## ⚙️ Configuration (`about:config`)

All preferences are optional and created automatically on use:

| Preference | Type | Default | Description |
| :--- | :---: | :---: | :--- |
| `userChrome.dldock.intercept` | Boolean | `true` | Intercept Firefox downloads and send to `aria2c` |
| `userChrome.dldock.threads` | Integer | `16` | Number of `aria2c` threads per file (`1–16`) |
| `userChrome.dldock.cookies` | Boolean | `true` | Pass Firefox profile cookies to `yt-dlp` |
| `userChrome.dldock.cookieProfile` | String | `""` | Custom Firefox profile path for `yt-dlp` cookies (empty = current) |
| `userChrome.dldock.autolog` | Boolean | `false` | Automatically open the log tab when a job starts |

## 📄 License

MIT License
