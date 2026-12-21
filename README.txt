LaraSam - Portable local PHP/Laravel environment for Windows
Build 0.7.0

GETTING STARTED
- Extract LaraSam-portable.zip anywhere writable (avoid Program Files) and run LaraSam.exe.
- Nothing is installed system-wide; everything lives inside this folder (data\ and runtime\).
- On first run, download Nginx, Apache, MySQL, Redis, Mailpit and PHP (8.1 - 8.4).
- Windows SmartScreen may warn on the first launch because the exe is unsigned.
  Choose "More info" -> "Run anyway".

FEATURES
- Switch between Nginx and Apache with one click.
- Per-site PHP versions (8.1 to 8.4) with FastCGI worker pools and .php-version pinning.
- PHP Extensions & php.ini Manager (+ Xdebug toggle) per PHP version.
- Built-in Mailpit local email catcher (SMTP 1025 + Web Inbox 8025 + .env copy).
- Laravel Workers Manager per site (Queue, Schedule, Reverb, Vite) with live logs.
- One-click Share Site via Cloudflare Quick Tunnel (free, no account required).
- Automatic .test virtual hosts, Windows hosts entries, and trusted local HTTPS.
- Built-in Database Explorer, .sql Import/Export, and one-click phpMyAdmin.
- Migrate wizard for Laragon, XAMPP, WAMP, and Herd (Sites + Auto-load MySQL DBs).
- Open in VS Code, per-site Terminal, and optional Windows User PATH toggle.
- Live log console with per-service, per-site, errors-only, search, and full-height expand.
- System Tray support: closing the window keeps services running in the background.

UPGRADING
- Extract a new build over your existing LaraSam folder. Your sites, settings,
  runtimes and MySQL data carry on.
