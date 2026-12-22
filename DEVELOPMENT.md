# Egg Switch — technical reference

This is the detailed "how it currently works" reference. For the pitch, see [`README.md`](README.md); for *why* things are built this way, see [`architecture-eggswitch-addon.md`](architecture-eggswitch-addon.md); for known gaps, see [`TODO.md`](TODO.md).

## Developing & testing

All commands run in the extension folder (`extensions/eggswitch` in the panel) unless noted.

```bash
npm install
npm run typecheck && npm test && npm run build
```

From the panel root (as the web server user, `sudo -u www-data` on a typical install):

```bash
php artisan p:extension:doctor extensions/eggswitch        # manifest, autoload, built files
php artisan p:extension:dev extensions/eggswitch --enable  # build + publish (add --watch for a watcher)
php artisan p:extension:pack extensions/eggswitch --output=eggswitch.pteroext
```

If the web server user's Node is too old to build (the panel and its SDK need Node 22.12 or later), run the dev command with a `PATH` that points to a recent Node. The SDK is a local package (`packages/sdk` of the panel), referenced as `file:../../packages/sdk`. The CI (`.github/workflows/ci.yml`, Node 22) checks the public panel (`pterodactyl/panel`, branch `2.0-develop`) out *inside* the extension (`.panel/`, ignored by git), builds its SDK, links it where the lockfile expects it (`../../packages/sdk`, the extension's place inside a panel) so that `npm ci` installs exactly the locked versions, then runs the type-check, the specs and the build; it follows the tip of `2.0-develop`, so a failing build can come from the panel itself; a second job lints the PHP (`src`, `routes`, `database`) and validates `composer.json`. Its actions are pinned by commit SHA.

Three ways to verify a change:

1. **Frontend**: Vitest with the SDK's test host (`src/client/**/*.spec.ts(x)`): the Switch game screen, the console banner, the tab's visibility rule and the admin screen. The specs mock `http` from the SDK.
2. **Backend, on a dedicated development panel** — never on a production one: the extension changes servers' eggs and reinstalls them, so every successful test wipes a server. There is no automated backend suite: call the routes with real API keys (an account API key is `identifier` + token, sent as a Bearer token) on a disposable server and disposable eggs. A scenario script, if you write one, should boot the panel, create its own fixtures and clean up after itself, and cover the three outcomes of every authorization: anonymous (401), unauthorized (403), allowed. Run one scenario at a time, from a clean state, and never republish the extension while one runs: the throttle counters and the fixtures are shared.
3. **With the checklist** at the end of this document, to replay after any change that touches the request, execution, job, listener or recovery command.

`php artisan` commands that change panel state (`p:extension:dev`, queue restarts) must run as the web server user so that file ownership stays right.

## What's in the codebase

| Role | File(s) |
|---|---|
| Manifest: screens, requirements | `extension.json` |
| Provider: routes, commands, schedule, event listener, the computed setting | `src/EggSwitchProvider.php` |
| Server routes (`/api/client/servers/{server}/extensions/eggswitch`) | `routes/server.php` |
| Admin routes (`/api/admin/extensions/eggswitch`) | `routes/admin.php` |
| HTTP controllers (thin layers) | `src/Http/Controllers/EggSwitchController.php`, `AllowedEggController.php` |
| The only authorization point (owner or root admin) | `src/Services/EggSwitchScopeService.php` |
| Single entry point for a request (checks, request creation, safety backup, cancellation) | `src/Services/EggSwitchRequestService.php` |
| Execution: egg change, then reinstall | `src/Services/EggSwitchExecutionService.php` |
| The panel's contracts, isolated in one class | `src/Support/PanelActions.php` |
| Waiting for the backup (safety net for the event) | `src/Jobs/WaitForBackupThenSwitchEggJob.php` |
| End of the backup and of the reinstall, reported by the panel | `src/Listeners/HandleServerOperation.php` |
| Unblocks stuck requests (scheduled every 5 minutes) | `src/Console/RecoverStuckCommand.php` |
| Whitelist: model, and the facade used by the rest of the code and by other extensions | `src/Models/AllowedEgg.php`, `src/Support/EggWhitelist.php` |
| Requests in progress | `src/Models/PendingReinstall.php` |
| Import of the Blueprint (1.x) list | `database/migrations/…_import_legacy_eggswitch_allowed_eggs.php`, `src/Support/LegacyImport.php`, `src/Console/LegacyImportCommand.php` |
| Order of activity events | `src/Support/ActivitySpacing.php` |
| "Switch game" screen and console banner | `src/client/screens/SwitchScreen.tsx`, `src/client/components/{EggPicker,VariablesForm,ConfirmDialog,ProgressPanel,ConsoleBanner}.tsx`, `src/client/visibility.ts` |
| Admin screen | `src/client/screens/AllowedEggsScreen.tsx`, `src/client/components/AllowedEggDialog.tsx` |
| Frontend API calls and types | `src/client/api.ts`, `src/client/types.ts`, `src/client/config.ts` |
| Frontend entry: screens, console slot, styles | `src/client/index.tsx`, `src/client/styles.css` |
| Tables | `database/migrations/` |

## Tables

- **`ext_eggswitch_allowed_eggs`**: one row per whitelisted egg (unique `egg_id`, `label`, `description`, boolean `self_service` and `for_addon`). No foreign key to `eggs`: the entry of a deleted egg stays visible in the admin screen so it can be cleaned up, and the user-facing list ignores IDs that no longer exist. Created empty.
- **`ext_eggswitch_pending_reinstalls`**: one row per request (`server_id`, `target_egg_id`, `source` = `self_service` or `addon`, `docker_image`, `environment` as JSON, `with_backup`, `backup_id`, `backup_uuid`, `status`, `requested_by`, `requested_at`, `cancelled_at`, `failed_reason`). It holds the current state; the history lives in the panel's activity log. Cascading foreign keys tie it to the server, the target egg and the requester: deleting any of them deletes the request (the linked backup is simply detached). Only one active row (`waiting_backup`, `ready_to_wipe` or `wiping`) per server; this rule is enforced by the code, not by an index. The model never serializes `requested_by`, `backup_id`, `backup_uuid` or `environment`.

## HTTP routes

**Server routes**, `/api/client/servers/{server}/extensions/eggswitch`. The panel's stack authenticates the user (session, two-factor requirement), answers 404 when the user has no access to the server, and answers 409 for any server its `validateCurrentState()` refuses: suspended, node in maintenance, installing or failed install, restore or transfer in progress (this includes `GET /status` for a root admin). It authorizes nothing about switching the egg, so every action starts with `EggSwitchScopeService::assertCanSwitch()`, reads included (403 otherwise).

| Method and route | Throttle | Role |
|---|---|---|
| `GET /eggs` | 60 per minute (prefix `eggswitch-read`) | Self-service eggs grouped by tag (an egg with several tags appears under each, one without any under "Other (no tag)", shown last), with their user-editable and user-viewable variables; current egg; backup limit and count; node state (responding or not, cached 10 s) |
| `GET /status` | 60 per minute (prefix `eggswitch-read`) | The server's active request, else the latest request of the last 15 minutes if it is `done` or `failed` (a later cancellation hides it), else `null` |
| `POST /reinstall` | 5 per 6 hours (prefix `eggswitch-write`) | Creates a request; replies 202 |
| `POST /cancel` | 30 per 60 minutes (prefix `eggswitch-cancel`) | Cancels the active request if it hasn't started wiping |

The throttle's third parameter is a key prefix: without it, Laravel counts requests per user only, and the groups would share one counter. Cancelling has its own counter so that five typos in the confirmation of a reinstall can never lock the owner out of cancelling.

`POST /reinstall` expects `egg_id`, `confirm_server_name` (exactly the server's name, compared after trimming), and optionally `with_backup` (boolean) and `environment` (a `{VARIABLE: value}` object, at most 200 entries, each value a string of at most 4096 characters or null). The server comes from the URL; there is no field for the Docker image: this route always takes the egg's default image. If the switch fails in the same request (no backup), errors written for the user (HTTP exceptions, validation, display exceptions) keep their own status; any other failure, a Wings connection failure included, gives a 202 carrying the `failed` request created by this call, with its fixed reason (and is rethrown if no such request exists). An allowed egg deleted since gives a 422.

The responses of `/status`, `/reinstall` and `/cancel` only return the request's `id`, `status`, `with_backup`, `failed_reason` and `target_egg_id`.

**Admin routes**, `/api/admin/extensions/eggswitch`, mounted under the panel's admin API group, which refuses everyone but root administrators (403) and Application API keys; each action checks `root_admin` again, and looks the entry up only after that check (the panel resolves route bindings before its admin middleware, which would otherwise tell a non-admin whether an id exists).

| Method and route | Throttle | Role |
|---|---|---|
| `GET /allowed-eggs` | 60 per minute (prefix `eggswitch-admin-read`) | The entries (with the egg's name and tags, `null` for a deleted egg) and the eggs of the panel for the picker |
| `POST /allowed-eggs` | 30 per minute (prefix `eggswitch-admin-write`) | Creates the entry of an egg, or replaces it if the egg is already listed |
| `PUT /allowed-eggs/{id}` | same | Edits an entry (the egg itself does not change) |
| `DELETE /allowed-eggs/{id}` | same | Deletes an entry |

## How a request flows

Everything goes through `EggSwitchRequestService`, in this order:

1. The user may switch this server (`assertCanSwitch`; 403 otherwise), on the server as loaded from the database.
2. The server's state allows it (`validateCurrentState()`: not suspended, node not under maintenance, no install in progress or failed first install, no restore or transfer in progress); otherwise 409.
3. The confirmation name matches (422).
4. The egg is in the right whitelist (422), and still exists on the panel (otherwise a `ModelNotFoundException`, which the route turns into a 422).
5. The Docker image is resolved (see below).
6. The server can be reinstalled: 409 if it is set to skip install scripts (`skip_scripts`, whatever its state, even after a failed reinstall that the panel's `canBeReinstalled()` lets through) or if `canBeReinstalled()` refuses it. Its node responds (503 otherwise, before any write).
7. The environment is filtered and completed (see below), then validated against the variables' rules (422).
8. In a transaction that locks the server's row: rejection if there's already an active request or if the server is still installing (409), then the request is created and the `eggswitch:reinstall-requested` event is written.

Then:

- **Without a safety backup**: the request is created as `ready_to_wipe` and `EggSwitchExecutionService::performSwitch()` is called within the same HTTP request. If it throws before it could record anything (a lock timeout, a lost connection), the request, still `ready_to_wipe`, goes to `failed` ("could not be started… please ask again") before the error is rethrown: it is never run later.
- **With a safety backup**: the request is created as `waiting_backup`. Backup slots are rechecked after the request is created: if there are none, the request goes to `failed` and the response is 422. The backup is started under the name "Before game switch (eggswitch)" (a failure to start it also fails the request; anything that isn't a message written for the user becomes a fixed 503). Both failures write the `eggswitch:backup-failed` event, like a backup that fails later. Otherwise the request keeps the backup's id and uuid, the `eggswitch:backup-started` event is written, and `WaitForBackupThenSwitchEggJob` is queued with a 15 s delay.

### Waiting for the backup

The panel reports the end of a backup with an `OperationCompleted` event (`operation = backup`, on success and on failure). `Listeners\HandleServerOperation` finds the waiting request by the backup's uuid and dispatches the job at once. The switch itself never runs in the listener, which is called inside Wings' callback.

`WaitForBackupThenSwitchEggJob` is also the safety net for a lost event: it checks the backup's state and re-queues itself every 30 s until it's finished (20 attempts, about 10 minutes). Then:

- backup failed: request goes to `failed`, `eggswitch:backup-failed` event;
- backup deleted while waiting: `failed` at once;
- backup succeeded but finished more than 15 minutes ago (`MAX_BACKUP_AGE_MINUTES`, e.g. a worker that was down): `failed`, the user has to ask again;
- backup succeeded: request goes to `ready_to_wipe`, then `performSwitch()`;
- attempts exhausted: a request still in `waiting_backup` or `ready_to_wipe` goes to `failed`, with no activity event.

Every transition made by the job is conditional on the expected status (`WHERE status = …`): a cancellation that arrived in the meantime is never overwritten. A run on a `ready_to_wipe` request (the job retrying itself) resumes with `performSwitch()`, unless the request has a safety backup older than 15 minutes, which fails it. A failure that `performSwitch()` has already recorded on the request is not retried: the request is `failed`.

### Execution

`EggSwitchExecutionService::performSwitch()`:

1. In a transaction, locks the request, does nothing if it was cancelled or is already `wiping`, `done` or `failed` (two runs of the job can overlap: the delayed one and the one the backup event dispatches), moves it to `wiping`, then locks the server (a failure from here on is recorded as in step 2).
2. Rechecks the server's state, that the requester may still switch it, that the egg is still in the whitelist it came through, and that the server can still be reinstalled (same `skip_scripts` rule as step 6 of the request).
3. Changes the egg through the panel's `ChangesServerEgg` contract without keeping the previous egg's variable values (egg, startup command, first Docker image; the requested image is then set if it is still one the egg declares; the server's "skip install scripts" setting is never changed), then writes the user's variables through `UpdatesServerStartup` at the user level, both inside one nested transaction. `eggswitch:egg-changed` event.
4. Outside the transaction, asks the panel to reinstall the server. `eggswitch:reinstall` event. The request stays `wiping`.
5. When the panel reports the end of the install (`OperationCompleted`, `operation = reinstall`), `HandleServerOperation` moves the `wiping` request to `done` (`eggswitch:completed`) or `failed` (`eggswitch:install-failed`, the server stays on the new game).

If step 2 or 3 fails: request goes to `failed`, `eggswitch:egg-change-failed` event (when the server could be loaded), nothing is modified on the server. If step 4 fails: request goes to `failed`, `eggswitch:reinstall-failed` event; the egg stays changed and a manual reinstall from the panel remains possible. The full error goes to the panel's log; `failed_reason` only keeps a message meant for the user.

### Stuck requests

`php artisan eggswitch:recover-stuck`, scheduled every five minutes without overlap:

- `waiting_backup` for over 20 minutes (since the request was made): if its backup finished successfully the job is dispatched again (and still refuses a backup older than 15 minutes), otherwise the request goes to `failed`;
- `ready_to_wipe` for over 5 minutes (since its last update): `failed`, never resumed, and the server is left untouched: wiping it long after the request, possibly after the user was shown an error, is what this rule prevents;
- `wiping` for over 120 minutes (since the move to `wiping`): left alone while the server is installing (up to 24 hours, then `failed` without touching the server); otherwise `done` if the server is on the target egg and an install finished after the wipe began, else `failed`.

### Statuses

```
without backup  : ready_to_wipe ──► wiping ──► done
                        │              └─────► failed
                        └─► cancelled / failed

with backup     : waiting_backup ──► ready_to_wipe ──► wiping ──► done
                        │                  │              └─────► failed
                        ├─► failed         └─► cancelled / failed
                        └─► cancelled
```

Cancellation is only accepted in `waiting_backup` or `ready_to_wipe` (409 afterwards; 404 if there's no active request). It doesn't delete the backup that was already started, which keeps using a slot until the user deletes it.

## Environment variables

- Only the target egg's variables flagged as **user-editable and user-viewable** are kept; everything else in the payload is ignored.
- Every kept variable missing from the payload gets its default value. A caller therefore only has to supply the variables it cares about.
- Values are validated at request time by the panel's validator (user level), then written at execution through the panel's startup update at user level, which filters again based on the variables' state at that moment. The previous egg's values are never carried over.
- `GET /eggs` only exposes those same variables, with their default value and rules.

## Docker image

With no image requested, it's the first image declared by the target egg (422 if the egg declares none). A requested image must be one of the images declared by the egg (422 otherwise). Only `requestReinstallForAddon()` can request one. At execution, an image the egg no longer declares falls back to the egg's first one.

## Calling from another extension

In the code and the PHP contract, "addon" means another extension calling Egg Switch (the name comes from Addon Browser, its first caller): `requestReinstallForAddon()`, `isAllowedForAddon()`, the `for_addon` column and the `addon` source. The admin screen calls the same list "For other extensions".

An extension that needs Egg Switch can declare it in its manifest (`requires.extensions`), so the panel refuses to enable it without Egg Switch; or it can keep it optional (`Extensions::isAvailable('eggswitch')` plus a check that the classes and methods it uses exist, as Addon Browser does) and hide the feature when it is missing. Either way, it resolves `EggSwitch\Services\EggSwitchRequestService` from the container, then calls:

```php
requestReinstallForAddon(
    User $user,               // the user actually authenticated for the current request
    Server $server,
    int $eggId,               // must be in the "For other extensions" list
    string $confirmServerName,
    bool $withBackup,
    array $environment,
    ?string $dockerImage = null,
): PendingReinstall
```

No HTTP route leads to it. The checks are exactly those of the flow above; only the whitelist being checked changes. Without a backup, the switch runs synchronously, in the caller's request.

What it can throw, unchanged, for the caller to turn into its own answer:

- `AuthorizationException`: the user may not switch this server;
- `HttpException` 422 (wrong confirmation name, egg not in the list, Docker image not offered, no backup slot), `ConflictHttpException` 409 (server state, a request already active, an install in progress), `HttpException` 503 (node unreachable, backup could not start);
- `ValidationException`: a variable value breaks its rule;
- `ModelNotFoundException`: the allowed egg was deleted from the panel;
- any error of the switch itself on the path without backup (a Wings failure, a panel service). The request is then already recorded as `failed` with its reason: the exception is passed through and the request is not returned (see `TODO.md`).

Other public pieces a caller may rely on:

- `EggSwitch\Support\EggWhitelist::isAllowedForAddon($eggId)`, to know whether an egg can be targeted;
- `EggSwitch\Support\EggWhitelist::isAllowed($eggId)`, the same for the self-service list;
- `EggSwitch\Services\EggSwitchScopeService::canSwitch(User $user, Server $server): bool`, the same "owner or root admin" rule the request applies, to decide whether to offer the action at all;
- the returned model's `id` and `requested_at`, the `status` and `failed_reason` columns of `ext_eggswitch_pending_reinstalls`, and the `PendingReinstall::STATUS_*`, `ACTIVE_STATUSES` and `CANCELLABLE_STATUSES` constants. `failed_reason` is always a fixed message written for the user (never a raw exception message), safe to display as is.

These, and the names of the public classes and methods cited here, are part of this contract. Addon Browser, for its modpack installs, uses `isAllowedForAddon()`, `canSwitch()` and `requestReinstallForAddon()`, then follows the request through its `status` and `failed_reason`.

## Activity log

Events written on the server, in the requester's name: `eggswitch:reinstall-requested`, `eggswitch:backup-started`, `eggswitch:backup-failed`, `eggswitch:egg-changed`, `eggswitch:egg-change-failed`, `eggswitch:reinstall`, `eggswitch:reinstall-failed`, `eggswitch:completed`, `eggswitch:install-failed`, `eggswitch:cancelled`. The admin screen writes `eggswitch:allowed-egg.created`, `.updated` and `.deleted` (actor: the admin; an edit also records the previous label and flags), in the same transaction as the change.

The panel offers no way to translate an extension's events, so they display as their raw key. It also sorts this log by timestamp to the second, with no tiebreaker: `ActivitySpacing` makes the extension wait one second before each event that follows another one of the same request, which adds a few seconds to a request.

## Screens

- **Switch game** (server screen, path `eggswitch`): the tab is visible to the owner and root administrators only, and only while the backend reports at least one self-service egg (`hasSelfService`, a setting computed from the whitelist every time it is read; the stored value is ignored, and the toggle that shows in the extension's settings is informational). A change to the list shows after the next page load. The games are one radio group per tag, usable with the keyboard (one tab stop per group, arrow keys, Home and End). During an install the screen stops calling the extension (the panel answers 409) and shows a generic progress panel, then reads everything again when the install completes.
- **Console banner** (slot `server.console.before`): shown to the same users as the tab, and not queried while the server installs or while no self-service egg exists. One read when the console opens and when the browser tab regains focus, then every 5 s only while a request seen as active is running. It shares the screen's status query (`statusQueryOptions()` in `src/client/api.ts`): one cache entry, one request per tick.
- **Admin → Egg Switch** (admin screen, path `eggswitch`): table of the whitelist with search, a filter by list, a "Sort by" choice that sorts the whole list, pagination, add/edit dialog and delete confirmation.

## Styling

The screens use the SDK's components and Tailwind utilities under the extension's prefix (`es:`), themed by the panel's own theme system. There is no stable class-name API for third-party themes.

## Importing the 1.x data

Migration `…_import_legacy_eggswitch_allowed_eggs` calls `LegacyImport::run()` once, on the first enable. The panel runs the migrations before it registers the extension's autoloader, so the migration loads `LegacyImport` by hand: that class must depend on Laravel only. Nothing from a given panel is in the code: the rows are read from the 1.x table `eggswitch_allowed_eggs` if it exists. The import is idempotent: an egg already in the 2.0 list is never overwritten, an egg that no longer exists is skipped and reported, ids and past requests are not copied, and a second run copies nothing (a 1.x row with no timestamps gets the current time). If the migration's import throws (an unexpected 1.x table), it is logged and the migration still completes, so enabling the extension never fails because of it. Rolling back the 2.0 table and migrating again while the 1.x table still exists brings its entries back, including ones deleted since. `LegacyImportCommand` (`eggswitch:legacy-import`) replays the same code; its options (`--dry-run`, `--drop-legacy`) and what they do for the administrator are described in [UPGRADING.md](UPGRADING.md).

## Manual test checklist

On a disposable server, with an owner account, a second account that isn't the owner (and a subuser), and a root admin:

- The second account and the subuser can neither read (`eggs`, `status`) nor act (`reinstall`, `cancel`), even with the server's UUID; the tab is not shown to them. A root admin who doesn't own the server can.
- An egg outside the whitelist is rejected, even if it exists on the panel. An egg that's only self-service is rejected by `requestReinstallForAddon()`, and the other way round.
- A wrong confirmation name is rejected.
- A non-editable or hidden variable sent in `environment` is never written; a value that doesn't respect its variable's rule, or that isn't text or a number (an array sent by another extension), is rejected at request time (422); no variable of the previous egg survives.
- With a safety backup: the request waits for the backup to finish, then the egg changes and the server reinstalls; the request only becomes `done` once the install has finished.
- With a safety backup but no free slot: rejected, and the request ends up `failed`, never stuck.
- Cancellation during `waiting_backup`: accepted; the backup finishes without the egg changing. Cancellation during `wiping`: 409.
- Removing the egg from the whitelist while the backup runs: the request fails with a clear reason instead of switching.
- Two close requests on the same server: only one goes through, the other gets 409, including when the first one has just reached `wiping` and the install is still running.
- Suspended server: the tab says it can't be switched right now.
- Server set to skip install scripts (also after a failed reinstall, and when the admin sets it while the backup runs): rejected with 409, and the setting stays on.
- Docker image outside the egg passed to `requestReinstallForAddon()`: rejected; with no image: the egg's default image.
- A request left in an active state by a killed process is settled by `eggswitch:recover-stuck`.
- Admin screen: add, edit, delete, search, filters, sort, an entry whose egg was deleted (shown as "egg deleted" and removable), the warning while nothing is offered for self-service.
- Import: with a copy of the 1.x table, `eggswitch:legacy-import --dry-run` then the real run, then a second run that copies nothing.

`POST /reinstall` is limited to 5 requests per 6 hours per user, rejected ones included: use several accounts, or clear the rate limiter cache, between runs of this checklist.
