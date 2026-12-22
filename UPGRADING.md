# Upgrading from the Blueprint version (1.x)

Egg Switch 2.0 is a native extension for Pterodactyl Panel 2.0. It replaces the Blueprint extension for Pterodactyl 1.x (Egg Switch 1.x), called "1.x" on this page. This page lists everything that changes for administrators and users, and what to do about it.

In short:

1. Let the switches in progress finish, or cancel them.
2. Upgrade the panel to 2.0 in place, on the same database.
3. Check your eggs' tags (see below).
4. Install Egg Switch 2.0 and enable it: the 1.x egg list is copied at that moment.
5. Check the list in **Admin → Egg Switch**.
6. Optionally, drop the 1.x tables with `php artisan eggswitch:legacy-import --drop-legacy`.

## Before you start

- **Blueprint is no longer used.** The extension is a `.pteroext` package installed with the panel's own extension system: **Admin → Extensions → Install** (tick *Enable after install*), or from the panel root `php artisan p:extension:install /path/to/eggswitch.pteroext --enable`. See [Installation](README.md#installation).
- **Requirements**: Pterodactyl Panel 2.0, currently its development version (see `extension.json` for the exact panel, SDK and PHP constraints), PHP 8.3 or later, a running queue worker (`pteroq`), and the panel's scheduler (`schedule:run` every minute). The switch waits for the safety backup in the background, and the scheduler runs `eggswitch:recover-stuck` every five minutes to unblock requests whose process was lost.
- **Finish or cancel the switches in progress before upgrading.** The 2.0 version never reads the 1.x requests: a request still waiting for its backup or still running when you upgrade will not be resumed, followed or shown in the tab.
- **Check your eggs' tags.** Nests no longer exist in panel 2.0: the "Switch game" tab groups the eggs by tag. The panel's upgrade already turns each nest of two or more eggs into a tag (and a nest named after a known game into that game's tag); an egg that was alone in its nest may end up with no tag, and is then listed under "Other (no tag)".

## Settings

There is nothing to carry over: the 1.x version had no `.env` key and no config file.

- The list of offered eggs is managed in **Admin → Egg Switch**, as before (see below for how the 1.x list is copied).
- **Admin → Extensions → Egg Switch** shows a single toggle, "Games available for self-service (automatic)". It is informational only: its value is computed from the egg list every time it is read, so changing it there has no effect. It is on when at least one egg is offered for self-service, and the "Switch game" tab is hidden while it is off.

## Data

- **Tables are renamed** from `eggswitch_allowed_eggs` and `eggswitch_pending_reinstalls` to `ext_eggswitch_allowed_eggs` and `ext_eggswitch_pending_reinstalls`.
- **The 1.x egg list is copied automatically** by a migration the first time the extension is enabled (not merely installed), if the 1.x table `eggswitch_allowed_eggs` exists. This needs the panel upgraded in place, on the same database: on a fresh 2.0 database there is no 1.x table, and egg ids would differ anyway, so the list has to be rebuilt by hand. Removing the Blueprint extension keeps its tables: the import still works afterwards. Each entry is added with its label, description and its two lists (self-service and for other extensions). Row ids are not kept. An entry whose egg no longer exists in the panel is skipped, and an egg already in the 2.0 list is never overwritten. Nothing is dropped. If the copy fails (an unexpected 1.x table, for example), the error is written to the panel's log and the migration still completes: run the command below to see why and copy again.
- **Past requests and requests in progress are not copied.** Past switches stay visible in each server's **Activity** tab, through the events the 1.x version wrote there.
- **Descriptions are now limited to 5,000 characters** (1.x had no limit). A longer description is copied as it is, but the entry can only be saved again from the admin screen once its description is shortened.

To inspect, replay or clean up the copy:

```bash
php artisan eggswitch:legacy-import --dry-run      # show what would be copied, egg by egg
php artisan eggswitch:legacy-import                # copy (an egg already in the 2.0 list is skipped)
php artisan eggswitch:legacy-import --drop-legacy  # drop the 1.x tables, after a confirmation
```

- `--dry-run` lists each 1.x entry with what would happen to it (would copy, skipped because the egg was deleted, skipped because it is already in 2.0) and changes nothing. Combined with `--drop-legacy`, nothing is dropped.
- A second run copies nothing new: every egg it finds is already in the 2.0 list.
- `--drop-legacy` first copies what is missing, like a plain run. It then shows the 1.x tables that still exist with their row counts, and asks for confirmation (the default answer is no). It drops the 1.x egg list only if every 1.x entry whose egg still exists has an entry in the 2.0 list, otherwise it keeps it and says so. The check only looks at whether each egg has an entry, not at its label or description: an entry skipped as "already in 2.0" counts as imported, so its 1.x label and description are lost with the table. The 1.x request history (`eggswitch_pending_reinstalls`) is dropped unconditionally, since 2.0 never reads it.
- `--drop-legacy` also removes the 1.x rows of the panel's `migrations` table once their tables are gone (only those rows: nothing else is touched).

## Where the tab and the banner appear

- **The "Switch game" tab only shows to the server's owner and to root admins.** In 1.x it showed on every server to every user, even when no game was offered ("No game is available to switch to on this panel").
- **The tab only shows while at least one egg is allowed for self-service** and that egg still exists in the panel. An entry whose egg was deleted offers nothing.
- **Changes to the list show after a page reload**: the panel keeps the tabs and the extension's configuration it received when the page was loaded. After the first egg is allowed, or the last one removed, users must reload the page (a hard reload if the browser still shows the old state) before the tab appears or disappears.
- **The console banner only shows to the owner and root admins.** It reads the request when the console opens and when the browser tab regains focus, then every 5 seconds only while a request is running (except during the reinstall itself: the panel then replaces the whole server page, console included, with its own installer screen). In 1.x the banner asked every 15 seconds, for every user who opened the console.
- **The banner's "View details" link only shows when the tab itself is visible.**
- **Current limit**: when the list only offers eggs "For other extensions" (none for self-service), the tab and the banner are hidden, so a switch started by another extension can't be followed or cancelled from Egg Switch.

## Permissions and limits

Some rules are stricter than in 1.x:

- **Who can switch**: the server's owner or a root admin. In 1.x only the owner could: a root admin who didn't own the server was refused.
- **Subusers** don't see the tab, and a direct call to the routes is refused (403), as in 1.x.
- **A server the user can't access answers 404**, from the panel's own server routes, instead of 403.
- **Every route answers 409**, status read included and root admins too, while the server is suspended, its node is in maintenance, it is installing (or its install failed), a backup is being restored or it is being transferred. This check is the panel's own, applied to every server route.
- **Authentication is handled by the panel**: session and two-factor authentication, as for any client route. The 1.x middleware for them is gone.
- **Account API keys** (client keys) can now call the client routes, like any other client route of the panel. Application API keys can't.
- **Rate limits**: reading (`/eggs`, `/status`) 60 requests per minute and `/reinstall` 5 per 6 hours per user (1.x allowed 10 per hour). `/cancel` now has its own counter, 30 per hour (in 1.x it shared the 10-per-hour counter of `/reinstall`, so failed confirmations could block a cancellation). The new admin API is limited to 60 reads and 30 changes per minute.
- **`environment` accepts at most 200 entries** (each value still at most 4096 characters).
- **The confirmation name is compared after trimming spaces** at both ends, on both the typed name and the server's name.

## Safety backup and requests

- **The safety backup is still not locked**: users manage their own backups. It still uses a backup slot after a cancellation, until it is deleted.
- **New age limit**: if the backup finished more than 15 minutes before the switch actually runs (a queue worker that was down, for example), the request fails with "The safety backup is too old, so the game switch was not started. Please ask again." The server is left untouched.
- **Waiting for the backup still lasts about 10 minutes at most**, but its end is now picked up at once through the panel's "backup completed" event, instead of at the next check.
- **A backup deleted while the request waits** fails the request at the next check, instead of waiting out the 10 minutes.
- **More is checked again when the switch runs**: the egg must still be in its list and the server must still be reinstallable, in addition to the server's state and the requester's right to switch (owner or root admin).
- **`done` now means the new game's install really finished.** In 1.x a request was `done` as soon as Wings accepted the reinstall. The request now stays `wiping` until the panel reports the end of the install, and becomes `failed` if the install script fails (the server then stays on the new game and can be reinstalled from the Settings tab).
- **The latest finished request stays visible for 15 minutes**: `/status` returns it (`done` or `failed`, with its reason) so a failure isn't lost. A cancelled request isn't shown.
- **New `eggswitch:recover-stuck` command**, run every 5 minutes by the panel's scheduler, so requests can't stay active forever: `waiting_backup` for more than 20 minutes fails (or is handed back to the job if the backup did finish), `ready_to_wipe` for more than 5 minutes fails and is never resumed (nothing was changed), `wiping` for more than 120 minutes becomes `done` or `failed` depending on the server, and fails after 24 hours if the server is still installing.
- **Cancellation is unchanged**: possible until the wipe starts; afterwards `/cancel` answers 409, and 404 when no request is active.

## API

For anyone calling the routes directly:

- **Client routes moved** from `/extensions/eggswitch/…` to `/api/client/servers/{server}/extensions/eggswitch/…` (`GET /eggs`, `GET /status`, `POST /reinstall`, `POST /cancel`): the server is in the path instead of a `server` query parameter or a `server_uuid` field.
- **New admin API** for the list, root admins only: `GET` and `POST /api/admin/extensions/eggswitch/allowed-eggs`, `PUT` and `DELETE /api/admin/extensions/eggswitch/allowed-eggs/{id}`. `POST` adds an egg, or replaces its entry when it is already listed.
- **`/eggs` groups are egg tags**, not nests.
- **`/status` can return `done` or `failed`** for 15 minutes after the end of a request. In 1.x it only returned an active request.

## Other extensions

- The "For other addons" list is now called **"For other extensions"**, with the same meaning: eggs another extension may request, never offered in the tab (Addon Browser, for example, uses it for its one-click modpack installs).
- **The PHP classes moved**: the namespace `Pterodactyl\BlueprintFramework\Extensions\eggswitch\…` is now `EggSwitch\…`, and the request model `EggSwitchPendingReinstall` is now `EggSwitch\Models\PendingReinstall` (the type returned by `requestReinstallForAddon()`). `EggWhitelist::allowedIds()`, `forAddons()` and `forAddonsIds()`, never used, are gone: `isAllowed($eggId)` and `isAllowedForAddon($eggId)` remain. An extension that calls Egg Switch can declare it in its manifest (`requires.extensions`), or keep it optional and check at run time that it is enabled; see "Calling from another extension" in [`DEVELOPMENT.md`](DEVELOPMENT.md).
- **A switch without backup now returns its request in `wiping`**, not `done`: `done` only comes once the install has finished. A caller that tested for `done` must follow the request until it ends.
- As before, only the egg's variables that are both user-editable and user-viewable are accepted; a missing one gets its default value.

## Interface changes

**Layout**

- The "Switch game" tab is built from the panel's own components and follows its theme: colours, fonts and corners come from the active theme instead of the fixed styling of 1.x.
- Anyone who opens the tab's address without being allowed to switch sees "Only the owner of this server can switch its game."
- When nothing is offered, the screen says "No game is available for switching on this panel yet. An administrator has to allow at least one." A suspended server, a node under maintenance or another operation running on the server gets its own message instead of the form.

**Choosing the game**

- Every offered egg is on one page, under headings named after the egg tags, instead of a card per nest that opens that nest's eggs (with "← Back to categories"). An egg with several tags appears under each of them, and eggs without a tag are listed under "Other (no tag)", shown last.
- The egg the server runs now is marked with a "Current game" badge.
- The list can be used with the keyboard: Tab reaches each group, the arrow keys move the selection within it, and Home and End jump to its first and last egg.
- Each variable shows its environment variable name and its validation rules under the field. Values you type for an egg are kept when you pick another egg and come back to it; 1.x reset them to the defaults on every change of egg.

**Safety backup and confirmation**

- The safety backup is a switch, "Make a safety backup first", off by default as in 1.x. Its hint gives the backup slots: "Backups used: X of Y.", or that no slot is free (delete one to make a safety backup), or "This server cannot make backups."
- The action button, "Switch to <name>", only appears once an egg is picked, below a warning that all the server's files will be deleted and that this cannot be undone once it has begun.
- The confirmation dialog is titled "Switch to <name>?", says whether a safety backup is made first, and its buttons are "Keep the current game" and "Switch game". You still type the server name to confirm; surrounding spaces are now ignored.

**Progress and results**

- Results and errors of your actions (start, cancel) are toasts instead of messages at the top of the page.
- While a switch runs, and whenever the server is being installed, the tab shows a progress panel in place of the form. Until the files start being deleted it offers "Cancel the switch" (1.x: "Cancel game switch"); after that it says the switch can no longer be cancelled.
- Once a switch has ended, the tab shows its result for 15 minutes: "The game switch is complete." or "The last game switch failed", with the reason. A "Dismiss" link hides it. 1.x showed no result once the request was over.

## Admin screen

- **The admin screen is a native page** with its own entry, Admin → Egg Switch, instead of Blueprint's Admin → Extensions → Egg Switch.
- **Eggs are added with the "Allow an egg" button**, which opens a dialog, instead of the fixed "Add or update an allowed egg" form at the top of the page. "Edit" opens the same dialog for an entry; its egg can't be changed, as in 1.x.
- **The egg picker is a flat list sorted by name**, with each egg's tags in brackets. It currently shows no egg IDs and has no groups (1.x grouped the eggs by nest and showed `#ID — name`). Eggs already in the list are not offered again.
- Picking an egg fills in the display name and description from the egg, but no longer overwrites what you already typed.
- "Label" is now "Display name" (up to 255 characters) and the description is limited to 5,000 characters. "Self-service" is on by default for a new entry (it was off in 1.x), and "For other addons" is now "For other extensions". With both off, the dialog says the egg stays in the list but is offered nowhere.
- **The table's columns** are "Egg ID", "Egg", "Tags", "Display name", "Description" and "Offered" (badges "Self-service", "Other extensions" or "Not offered"). Long descriptions are shortened, with the full text on hover. An entry whose egg was deleted from the panel shows an "egg deleted" badge and can still be removed.
- **Above the table**: a search box (name, display name, description or tag), a "Show" menu ("All entries", "Offered in the tab", "For other extensions", "Offered nowhere", "Egg deleted from the panel") and "Sort by" ("Egg ID", "Egg", "Display name") with a button for the direction. The list is paginated, 10 eggs per page.
- There is currently no sorting by clicking a column header and no per-column value filters, as 1.x had.
- A warning shows when no egg is offered for self-service, since the "Switch game" tab is then hidden on every server.
- **Removing an entry** asks for confirmation in a dialog instead of the browser's own prompt, and warns that requests for this game that are waiting for their safety backup will fail. Turning off one of an entry's two settings has the same effect on the requests that came through it.
- **Every change is written to the panel's activity log** as `eggswitch:allowed-egg.created`, `eggswitch:allowed-egg.updated` or `eggswitch:allowed-egg.deleted`. The panel currently shows these events under their raw key.

## Removed

- **Theme class names**: 1.x put `eggswitch-*` classes on its elements for theme addons (`eggswitch-page`, `eggswitch-nest-card`, `eggswitch-egg-card`, `eggswitch-variable`, `eggswitch-backup-option`, `eggswitch-submit-btn`, `eggswitch-confirm-dialog__*`, `eggswitch-console-banner`, and the alert classes such as `eggswitch-active-alert`). 2.0 is built from the panel's components and theme, styled with `es:`-prefixed utilities, and has no stable class-name API, so these classes are gone.
- **Nests and the two-step picker**: nests no longer exist in Pterodactyl 2.0, so the nest cards ("N games available"), the "← Back to categories" link and the "Nest" column of the admin table are gone. Eggs are grouped by tag instead.
- **The "Switch game" button that was always shown**, disabled until an egg was picked: the "Switch to <name>" button replaces it once an egg is picked.
- **The "<name> options" heading** above the variables.
- **On the admin screen**: the notice that egg IDs differ between panels, and the "Clear form" button.

## Uninstalling

`php artisan p:extension:remove eggswitch` (or the **Remove** button) deletes the extension's files but **keeps its database tables**, so nothing is lost if you install it again.

To erase the extension's tables as well, drop the `ext_eggswitch_*` tables **and** delete the extension's three rows from the panel's `migrations` table (names starting with `2026_10_19_10000`): otherwise a later install won't create the tables again.

If you erase them this way while the 1.x table `eggswitch_allowed_eggs` still exists, the next install copies its entries again. Drop it before removing the extension, with `php artisan eggswitch:legacy-import --drop-legacy`.
