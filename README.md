# LaraSam

**A fast, portable local PHP & Laravel development environment for Windows.**

Switch between **Nginx** and **Apache**, run multiple **PHP versions (8.1 – 8.4)** side-by-side per site, enable **trusted local HTTPS** in one click, inspect **MySQL** databases without leaving the app, and watch **live logs** — all inside a single self-contained folder.

> **100% Portable** — Nothing is installed system-wide unless you explicitly enable the optional User `PATH` toggle. Delete the folder and your system stays clean.

---

## Why LaraSam?

| Feature | LaraSam | Laragon | XAMPP |
| --- | :---: | :---: | :---: |
| 100% Portable folder | ✅ | ✅ | ⚠️ |
| Switch **Nginx** ↔ **Apache** per click | ✅ | ⚠️ Manual | ❌ Apache only |
| **Per-site PHP versions** running simultaneously (8.1–8.4) + `.php-version` pinning | ✅ | ❌ One active globally | ❌ One version |
| One-click trusted local **HTTPS (`.test`)** | ✅ | ⚠️ Manual CA | ❌ |
| Built-in **Database Explorer** + **Import/Export `.sql`** + **phpMyAdmin** | ✅ | ⚠️ External HeidiSQL | ⚠️ phpMyAdmin only |
| **Live Log Console** (per-site, errors, slow queries, search) | ✅ | ❌ | ❌ |
| **Migrate from Laragon / XAMPP** wizard (Sites + Databases) | ✅ | — | — |
| Minimize to **System Tray** (services stay running) | ✅ | ✅ | ✅ |
| Site **Terminal** with project's PHP on `PATH` + optional global `PATH` | ✅ | ✅ | ❌ |

---

## Quick Start

### 1. Download & Extract
1. Download the latest **`LaraSam-portable.zip`** from the [Releases](../../releases) page.
2. Extract it to any writable folder (for example `C:\LaraSam` or `D:\Tools\LaraSam` — avoid `C:\Program Files`).
3. Run **`LaraSam.exe`**.

> **Windows SmartScreen note:** Because the portable `.exe` is unsigned, Windows may show *"Windows protected your PC"* on the first launch. Click **More info → Run anyway**.

### 2. First Run (Download Runtimes)
- On first launch, LaraSam opens the **Runtimes** panel to download **Nginx**, **Apache**, **MySQL 8.4**, **Redis**, and **PHP (8.1 – 8.4)** directly into `runtime\`.
- Click **Install essentials** (or pick only what you need), then click **Start all** in the sidebar.

### 3. Add Your First Site
- Click **`+ New`** in the **Sites** section to:
  - Add an existing project folder (auto-detects Laravel `public/`, WordPress, plain PHP, and `.php-version` / `composer.json` PHP versions), **or**
  - Create a brand-new Laravel project via Composer.
- LaraSam automatically writes the virtual host, updates your Windows `hosts` file, creates the site's database, and can issue a trusted local SSL certificate.
- Click **`Pin .php-version`** in Site Details to commit a `.php-version` file (e.g. `8.3`) to your repo so teammates automatically get the exact same PHP runtime on clone.
- Click **`</> VS Code`** to open the project folder directly in VS Code.

---

## Migrating from Laragon, XAMPP, WAMP, or Herd

Switching takes less than a minute:

### Option A — Import Projects & Databases with the Migrate Wizard
1. Click **`Migrate`** in the **Sites** sidebar header (or via the `⋯` menu → **Migrate from Laragon / XAMPP**).
2. **Projects tab**: LaraSam automatically detects `C:\laragon\www`, `C:\xampp\htdocs`, `C:\wamp64\www`, and `Herd` (or click **Browse** for any folder). Select the projects you want and click **Import selected sites**.
3. **Databases tab**: Enter your old MySQL host/port/credentials, click **Connect & list databases**, select the databases you want, and click **Transfer selected databases**.
   - Transfers safely using `mysqldump` (never copies raw MySQL `data/` folders, avoiding InnoDB corruption across versions).

### Option B — Import `.sql` Backups Directly
1. Open **Database** from any site header.
2. Select a database on the left and click **`Import .sql`** (or **`Export .sql`** to back up any database).

---

## Using PHP & MySQL in Your Terminal / VS Code

LaraSam gives you two ways to run `php`, `php artisan`, and `mysql`:
- **Per-site Terminal**: Click **`>_ Terminal`** in any site header to open PowerShell directly in that project's folder with that site's exact PHP version and MySQL on `PATH`.
- **Global User PATH (VS Code / PowerShell / CMD)**: Click **`Manage`** next to **PHP versions** → toggle **Add to PATH**. This updates only your Windows User `PATH` (no admin rights required) and can be toggled off anytime.

---

## System Tray & Background Mode

- Closing the window (`X`) minimizes LaraSam to the **System Tray** while keeping Nginx/Apache, PHP, MySQL, and Redis running in the background.
- Click the tray icon to show/hide LaraSam.
- Right-click the tray icon to **Start all**, **Stop all**, or **Quit LaraSam** (stops all services cleanly and exits).

---

## Upgrading

Extract the new `LaraSam-portable.zip` **directly over** your existing LaraSam folder. Your `data\` (sites, settings, SSL CA, MySQL databases) and `runtime\` binaries are preserved automatically.

> Never copy `data\` from one installation into another machine. Use **Export `.sql`** / **Import `.sql`** for moving databases.

---

## Project Structure (Source)

```text
resources/app/
├── main.js              # Electron main process, IPC handlers, System Tray
├── preload.js           # Safe contextBridge API
├── lib/
│   ├── apache.js        # Apache httpd.conf & vhost generator (FastCGI balancer)
│   ├── vhosts.js        # Nginx nginx.conf & vhost generator
│   ├── services.js      # Process supervisor (Nginx, Apache, PHP, MySQL, Redis)
│   ├── runtimes.js      # Runtime catalog, downloader & verifier
│   ├── db.js            # MySQL queries, table browser, .sql import/export
│   ├── migrate.js       # Laragon / XAMPP / WAMP / Herd project & DB migration
│   ├── envpath.js       # Optional Windows User PATH toggle
│   ├── ssl.js           # Local CA & per-site TLS certificates
│   ├── hosts.js         # Elevated Windows hosts file manager
│   ├── phpmyadmin.js    # Bundled phpMyAdmin integration
│   ├── logs.js          # Live log tailer & parser
│   └── sites.js         # Framework & docroot auto-detection
└── renderer/
    ├── index.html
    ├── styles.css
    └── app.js
```

---

## Author

Built by **Eslam Marey** — [GitHub](https://github.com/eslamar3y) · [LinkedIn](https://www.linkedin.com/in/eslam-mohamed-marey)

---

## License

See [LICENSE](LICENSE).
