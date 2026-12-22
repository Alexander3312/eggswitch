# Egg Switch for Pterodactyl

**Egg Switch** is a native [Pterodactyl 2.0](https://pterodactyl.io/) extension that lets a server's owner reinstall it as a different game (an *egg*, in Pterodactyl terms; for example, going from a Vanilla server to a Forge one), from a list chosen by the admin, with an optional safety backup before the reinstall.

> **Branches.** `main` (this one) targets Pterodactyl 2.0 and its native extension model. The [Blueprint](https://blueprint.zip/) version for Pterodactyl 1.x lives on the `pterodactyl-1.x` branch. Coming from it? Read [`UPGRADING.md`](UPGRADING.md).

## Features

- **"Switch game" tab** on every server: the user picks an egg (grouped by the egg's tags), adjusts its variables if the egg exposes any, and confirms by typing the server's name.
- **Optional safety backup** before the reinstall, if the server has a free backup slot. The egg only changes once the backup has finished successfully. A backup that finished more than 15 minutes earlier (for example while the queue worker was down) is not relied on: the request fails and has to be made again.
- **Cancel** while the safety backup runs, or just before the egg change starts.
- **Progress and result**: the tab follows the request until the new game's install script has really finished, and a failure is shown with its reason for 15 minutes.
- **Banner on the server's console** while a game switch is pending or in progress.
- **Admin screen** (Admin → Egg Switch) to choose which eggs are offered, without touching the code or redeploying.
- **History** in the panel's native Activity tab (request, backup, egg change, reinstall, completion, cancellation, failures).
- **Entry point for other extensions**: [Addon Browser](https://github.com/Alexander3312/addonbrowser) uses it to install a Minecraft modpack in one click (owner or root admin only; see the Modpacks section of its README).

## Requirements

- Pterodactyl Panel 2.0, currently its development version (see `extension.json` for the exact panel, SDK and PHP constraints), PHP 8.3 or later.
- A running queue worker (`pteroq`) and the panel's scheduler (`schedule:run` every minute): the switch waits for the backup in the background, and a command run every five minutes unblocks requests whose process was lost.
- For the safety backup option: a backup limit above zero on the servers concerned.
- Eggs whose install script **empties the server** before installing (see [Preparing eggs](#preparing-eggs)).

## Installation

1. Get a `.pteroext` package: download a release, or build one from this repository (see [`DEVELOPMENT.md`](DEVELOPMENT.md#developing--testing)).
2. **Admin → Extensions → Install**, choose the file and tick *Enable after install* — or from the panel root:

   ```bash
   php artisan p:extension:install /path/to/eggswitch.pteroext --enable
   ```

3. Open **Admin → Egg Switch** and add the eggs to offer (see [Configuration](#configuration)). The list is empty after installation, so the "Switch game" tab is hidden until you do.
4. Make sure your queue worker is running.

Installing runs the extension's migrations (tables `ext_eggswitch_*`). Users must reload the panel to get the new frontend.

## Updating

Install the new package the same way (from the command line, add `--replace`): the extension keeps its enabled state, the panel runs the new migrations and restarts the queue workers by itself.

### Updating from the Blueprint version

The 1.x egg list is copied automatically the first time the extension is enabled (the `eggswitch:legacy-import` command inspects, replays or cleans up that copy). Nests no longer exist in Pterodactyl 2.0: the tab groups the eggs by tag, so check that each egg you offer has one.

See [UPGRADING.md](UPGRADING.md) for everything that changes.

## Uninstalling

`php artisan p:extension:remove eggswitch` (or the **Remove** button). Files and assets are deleted; **the database tables are kept**, so nothing is lost if you reinstall later. To erase the data, drop the `ext_eggswitch_*` tables by hand **and** delete the extension's three rows from the `migrations` table (names starting with `2026_10_19_10000`): otherwise a later install would not create the tables again. If you erase them this way while the 1.x table `eggswitch_allowed_eggs` still exists, the next install copies its entries again: drop it before removing the extension, with `php artisan eggswitch:legacy-import --drop-legacy`.

## Configuration

Everything is set in **Admin → Egg Switch** (root administrators only). For each egg, you choose a display name, a description, and which list(s) it appears in:

- **Self-service (server page)**: the egg appears in users' "Switch game" tab.
- **For other extensions**: the egg can only be targeted by another extension that calls Egg Switch (for example Addon Browser's modpack eggs), never from the tab. Useful for an egg whose variables must be filled in by a program, not by hand (a project ID, a version ID…).

The two lists are independent: an egg can be in one, the other, both, or neither.

Egg IDs differ from one panel to another: always pick the egg from the admin screen's dropdown, and don't copy an ID noted elsewhere. The tab stays hidden while no egg is offered for self-service; the admin screen says so.

Removing an egg, or one of its two flags, makes the requests that are still waiting for their safety backup through that flag fail (the egg is checked again when the switch is about to run).

### Preparing eggs

Egg Switch changes the server's egg, then asks Wings to rerun the new egg's install script. **Neither Egg Switch nor Pterodactyl's native reinstall deletes any files**: without a precaution, the old game's files stay on the server, mixed with the new ones.

Every egg you offer must therefore wipe the server at the very start of its install script, right after the first line (`#!/bin/bash` or `#!/bin/ash`):

```bash
find /mnt/server -mindepth 1 -delete
```

The eggs shipped with Pterodactyl don't do this: add this line to each egg before offering it. It deletes every file on the server each time that egg is installed or reinstalled, including a reinstall started from the panel.

## Addon Browser integration

[Addon Browser](https://github.com/Alexander3312/addonbrowser) uses Egg Switch to install a Minecraft modpack: its modpack eggs go in the "For other extensions" list.

## Security at a glance

- Only the server's **owner** and root administrators can change its egg, and this is rechecked on every request, even just to display the tab. Authentication, two-factor authentication and the 404 for a server you can't see are handled by the panel.
- Only eggs in the matching list are accepted, even if the requested egg exists on the panel.
- Only the variables the egg declares as editable and visible to the user are taken into account, and their values are validated before anything happens. No variable is ever written with administrator rights.
- The switch is refused on a suspended server, a node in maintenance, or during an install, a restore or a transfer, as well as on a server whose first install failed or that is set to skip install scripts.
- Only one active request per server at a time.
- Other extensions go through exactly the same checks, without exception.

## Limitations

- Currently, only the owner and root administrators can change the egg: the tab is hidden from subusers, whatever their permissions, and a direct call is refused. A dedicated subuser permission does not exist yet.
- The Activity tab shows the extension's events under their raw key (`eggswitch:reinstall` instead of a readable sentence): the panel does not offer a way to translate an extension's events yet.
- The screens are currently in English only: translations are not supported yet (a pull request is welcome, see [`TODO.md`](TODO.md)).
- **The tab may take a reload to appear.** The panel keeps the tabs and the extension's configuration it received when the page was loaded: after the first egg is allowed (or the last one removed), users must reload the page (a hard reload if the browser still shows the old state) before the "Switch game" tab appears or disappears.
- **The tab may sit in the "More" menu.** The panel moves the tabs of extensions that don't fit the width of the server's navigation bar into "More"; on a narrow window or with many extensions, look there. This is the panel's behaviour and the extension doesn't change it.

The full list is in [`TODO.md`](TODO.md).

## Development

There is a Vitest suite for the screens; the backend has no PHPUnit suite. See [`DEVELOPMENT.md`](DEVELOPMENT.md) for how it works in detail and how to verify a change, [`architecture-eggswitch-addon.md`](architecture-eggswitch-addon.md) for the reasoning behind the non-obvious decisions, and [`TODO.md`](TODO.md) for known gaps. Most of the code was written with heavy AI assistance (Claude).

## Contributing

Issues and pull requests are welcome. Read [`DEVELOPMENT.md`](DEVELOPMENT.md) and [`architecture-eggswitch-addon.md`](architecture-eggswitch-addon.md) before touching the security checks or the request flow: they explain rules you can't guess from reading the code.

## License

Copyright (C) 2026 Alexander3312. Licensed under the GNU GPL, version 3 or (at your option) any later version — see [`LICENSE`](LICENSE).
