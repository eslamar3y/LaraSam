# LaraSam

**A fast, portable, 100% free & open-source local PHP & Laravel development environment for Windows.**

Switch between **Nginx** and **Apache**, run multiple **PHP versions (8.1 – 8.4)** side-by-side per site with committable `.php-version` pinning, manage **Laravel Queue / Schedule / Reverb / Vite workers**, catch local emails with **Mailpit**, share sites online with **Cloudflare Quick Tunnels**, configure **PHP extensions & `php.ini`**, inspect **MySQL** databases, and watch **live logs** — all inside a single self-contained folder.

> **100% Portable & Unlimited** — No site limits, no paywalled features, and nothing installed system-wide unless you enable the optional User `PATH` toggle. Delete the folder and your system stays clean.

---

## Why LaraSam?

| Feature | LaraSam | FlyEnv | EnvKit | Laravel Herd (Free) | Laragon | XAMPP |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| 100% Free & Open Source (unlimited sites) | ✅ | ⚠️ 3-site free cap | ✅ | ⚠️ Pro features paid | ✅ | ✅ |
| 100% Portable single folder | ✅ | ⚠️ | ❌ | ❌ | ✅ | ⚠️ |
| Switch **Nginx** ↔ **Apache** in one click | ✅ | ✅ | ✅ | ❌ Nginx only | ⚠️ Manual | ❌ Apache only |
| **Multi-PHP per site** simultaneously + `.php-version` pinning | ✅ | ✅ | ✅ | ✅ | ❌ Global only | ❌ One version |
| **PHP Extensions & `php.ini` Manager** (+ Xdebug toggle) | ✅ | ✅ | ✅ | ⚠️ Pro | ⚠️ Manual | ❌ Manual |
| **Laravel Workers** (`queue`, `schedule`, `reverb`, `vite`) + **Quick Actions & Sync `.env`** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **Database Snapshots** (Time Machine: Save & Restore in 1 click) | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Built-in **Dumps Server** (Ray-compatible + `ldump()`) | ✅ | ❌ | ❌ | ⚠️ Pro | ❌ | ❌ |
| Built-in **AI / MCP Server** (Cursor · Antigravity · Claude) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| Built-in **Mailpit** (local email inbox + `.env` copy) | ✅ | ✅ | ✅ | ⚠️ Pro | ❌ | ❌ |
| One-click **Share Site** (Cloudflare Quick Tunnel, no account) | ✅ | ❌ | ❌ | ⚠️ Expose | ⚠️ Manual | ❌ |
| One-click trusted local **HTTPS (`.test`)** | ✅ | ✅ | ✅ | ✅ | ⚠️ Manual CA | ❌ |
| Built-in **Database Explorer** + `.sql` Import/Export + phpMyAdmin | ✅ | ❌ | ✅ | ❌ | ⚠️ External | ⚠️ phpMyAdmin |
| **Migrate from Laragon / XAMPP** (Sites + Auto-load MySQL DBs) | ✅ | ❌ | ✅ | ❌ | — | — |
| **Live Log Console** (Web, PHP, MySQL, Redis, Workers + search) | ✅ | ⚠️ | ✅ | ⚠️ Pro | ❌ | ❌ |
| **VS Code** + per-site **Terminal** + optional global User `PATH` | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ |

---

## Quick Start

### 1. Download & Extract
1. Download the latest **`LaraSam-portable.zip`** from the [Releases](../../releases) page.
2. Extract it to any writable folder (for example `C:\LaraSam` or `D:\Tools\LaraSam` — avoid `C:\Program Files`).
3. Run **`LaraSam.exe`**.

> **Windows SmartScreen note:** Because the portable `.exe` is unsigned, Windows may show *"Windows protected your PC"* on the first launch. Click **More info → Run anyway**.

### 2. First Run (Download Runtimes)
- On first launch, LaraSam downloads **Nginx**, **Apache**, **MySQL 8.4**, **Redis**, **Mailpit**, and **PHP (8.1 – 8.4)** directly into `runtime\`.
- Click **Install essentials** (or pick what you need), then click **Start all** in the sidebar.

### 3. Add Your First Site
- Click **`+ New`** in the **Sites** section to add an existing project folder (auto-detects Laravel `public/`, WordPress, plain PHP, and `.php-version` / `composer.json` PHP version) or create a new Laravel project via Composer.
- Click **`Pin .php-version`** in Site Details to commit a `.php-version` file so teammates automatically get the same PHP runtime on clone.
- Use **`</> VS Code`** to open the project in VS Code, **`>_ Terminal`** for a pre-configured shell, **`↗ Share`** for a live public `trycloudflare.com` URL, and the **Workers** bar to toggle `Queue`, `Schedule`, `Reverb`, and `Vite`.

---

## Migrating from Laragon, XAMPP, WAMP, or Herd

1. Click **`Migrate`** in the **Sites** sidebar header.
2. **Projects tab**: Auto-detects `C:\laragon\www`, `C:\xampp\htdocs`, `C:\wamp64\www`, and `Herd` (or browse any folder). Select projects and click **Import selected sites**.
3. **Databases tab**: Click **Auto-load Laragon** or **Auto-load XAMPP** — LaraSam temporarily starts your old MySQL/MariaDB on port `33071` (without touching its config), lists all your databases, and transfers them safely via `mysqldump`.
4. You can also use **`Import .sql`** / **`Export .sql`** anytime inside the **Database Explorer**.

---

## Mailpit (Local Email Catcher)

1. Click **`Install`** on the **Mailpit** row in the Services sidebar (~15 MB), then toggle it ON.
2. Click **`.env`** on the Mailpit row to copy ready-to-paste Laravel `MAIL_*` settings (`127.0.0.1:1025`).
3. Click **`Inbox`** to open the Mailpit web UI at `http://127.0.0.1:8025`.

---

## PHP Extensions & `php.ini` Settings

1. Click **`Manage`** next to **PHP versions** in the sidebar.
2. Click **`Settings`** next to any installed PHP version to adjust `memory_limit`, `upload_max_filesize`, `post_max_size`, `max_execution_time`, toggle **Xdebug** (port `9003`), and enable/disable extensions in `ext/`.
3. Saving automatically rewrites `php.ini` and restarts PHP workers if running.

---

## Using PHP & MySQL in Your Terminal / VS Code

- **Per-site Terminal**: Click **`>_ Terminal`** in any site header to open PowerShell in that project with its exact PHP version and MySQL on `PATH`.
- **Global User PATH**: Click **`Manage`** next to **PHP versions** → **Add to PATH** (updates only your Windows User `PATH`, no admin required, toggle off anytime).

---

## System Tray & Background Mode

- Closing the window (`X`) minimizes LaraSam to the **System Tray** while keeping all services running.
- Right-click the tray icon to **Open LaraSam**, **Start all**, **Stop all**, or **Quit LaraSam**.

---

## Upgrading

Extract the new `LaraSam-portable.zip` **directly over** your existing LaraSam folder. Your `data\` (sites, settings, SSL CA, MySQL databases) and `runtime\` binaries are preserved automatically.

---

## Author

Built by **Eslam Marey** — [GitHub](https://github.com/eslamar3y) · [LinkedIn](https://www.linkedin.com/in/eslam-mohamed-marey)

---

## License

See [LICENSE](LICENSE).
