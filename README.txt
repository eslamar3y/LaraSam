LaraSam - Portable local PHP/Laravel environment for Windows
Build 0.6.8

GETTING STARTED
- Extract LaraSam-portable.zip anywhere writable (avoid Program Files) and run LaraSam.exe.
- Nothing is installed system-wide; everything lives inside this folder (data\ and runtime\).
- On first run, download Nginx, Apache, MySQL, Redis and PHP (8.1 - 8.4) from the Runtimes panel.
- Windows SmartScreen may warn on the first launch because the exe is unsigned.
  Choose "More info" -> "Run anyway".

FEATURES
- Switch between Nginx and Apache with one click.
- Per-site PHP versions (8.1 to 8.4) with independent FastCGI worker pools and committable .php-version pinning.
- Open in VS Code button, per-site Terminal button, and optional Windows User PATH toggle.
- Automatic .test virtual hosts, Windows hosts entries, and trusted local HTTPS.
- Built-in Database Explorer, .sql Import/Export, and one-click phpMyAdmin.
- Migrate wizard to import projects and databases from Laragon, XAMPP, WAMP, or Herd.
- Per-site Terminal button + optional Windows User PATH toggle for VS Code / PowerShell.
- Live log console with per-service, per-site, errors-only, search, and full-height expand.
- System Tray support: closing the window keeps services running in the background.

UPGRADING
- Extract a new build over your existing LaraSam folder. Your sites, settings,
  runtimes and MySQL data carry on.
- Never copy the data\ folder between installs; use Export .sql / Import .sql instead.
