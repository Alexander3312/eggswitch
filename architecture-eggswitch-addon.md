# Architecture — Egg Switch (`eggswitch`)

Why the extension is built the way it is: the decisions that needed making, and the reasons behind them. The current implementation details live in [`DEVELOPMENT.md`](DEVELOPMENT.md), known limitations in [`TODO.md`](TODO.md). It describes the native Pterodactyl 2.0 version; upgrading from the Blueprint version is covered in [`UPGRADING.md`](UPGRADING.md).

---

## 1. Goal

Let a server's owner, without being an admin, reinstall their server with a different egg, chosen from those an admin has picked, with an optional safety backup beforehand. Changing a server's egg is normally reserved for the panel's admins: the whole difficulty is opening this action to a user on their own servers, and only there.

The extension stays generic: it knows no game, no mod loader (Forge, Fabric…), no particular egg. It handles a target egg, the variables it declares, and the panel's native services. Creating or adapting an egg remains an admin task, done with Pterodactyl's own tools; making an egg available only takes adding it to a list in the admin screen.

---

## 2. Security model

### What the panel does, and what it does not

The panel's route stack for an extension's server routes handles authentication, the session, the mandatory two-factor setting and the **404 when the user has no access to the server**, and it refuses (409) a suspended server, a node in maintenance, or a server that is installing, failed its install, or is being restored or transferred. That says **nothing** about the right to switch the egg: it only says "this user may see this server".

**Every action that touches a server, reads included**, therefore starts with `EggSwitchScopeService::assertCanSwitch()`, on the server reloaded from the database, never on an id from the payload. It's the only check that actually authorizes anything, and it is never assumed that the stack has already done it. Admin routes sit under the panel's admin API group, which refuses everyone but root administrators and Application API keys; each action checks `root_admin` again.

The extension reserves the egg change for the **owner and root administrators**, without going through the panel's subuser permissions: changing the egg wipes the whole server, an action heavier than anything a subuser can do natively, so no permission is registered for it. Opening this action to subusers someday would be done in `assertCanSwitch()` only, with a dedicated permission.

### A single entry point, no shortcut

Every request, whether it comes from the HTTP route or from another extension, goes through `EggSwitchRequestService`. The two public methods (`requestReinstall()` and `requestReinstallForAddon()`) differ only in the whitelist being checked; everything else is one private method. Another extension gets no exception: same authorization with the user actually authenticated, same variable filter, same state checks. A bug in a calling extension must never become a way around these rules, hence the centralization rather than duplication.

### What the user must never be able to do

- Act on a server that isn't theirs, even with a valid UUID.
- Pick an egg outside the whitelist, even if it exists on the panel.
- Write a variable the admin made non-editable or hidden.
- Pick a Docker image the egg doesn't declare.
- Start the reinstall before a requested safety backup has finished, or request a safety backup with no free slot.
- Cancel once the reinstall has started.
- Change the egg of a suspended server, or one with an install, restore or transfer in progress, or whose first install has failed.

Each of these points is rechecked server-side, never just greyed out in the interface. The confirmation by server name is rechecked too: a field filled in the interface doesn't protect against a direct call.

---

## 3. No privilege elevation for the variables

Changing a server's egg through a startup update at the administrator level would also disable the variable filter: in a single elevated call, a user could write any variable of the target egg, including those an admin has locked. The egg and the variables must therefore go through two separate calls.

The panel has a contract that only changes the egg (`ChangesServerEgg`: egg, startup command and default Docker image, without touching the variables' filter). The egg changes through that contract, then **the variables go through `UpdatesServerStartup` at the user level**, and the panel's own filter applies, on the variables' state at execution time: if an admin locks a variable while a backup is pending, the current state wins. The egg is changed **without keeping the previous egg's values** (a game switch starts from scratch, with the target egg's defaults), so nothing leaks from the old game.

Both steps are grouped in one nested transaction. Without it, a validation failure on the variables would only roll back the second one: the egg would be changed without a reinstall, and the server would run the new egg on the old one's files.

On top of the panel's filter, the request itself only keeps the user-editable and user-viewable variables, and validates their values at request time. An invalid value is thus rejected right away, and not after a backup of several minutes.

---

## 4. Centralized defaults and Docker image

The panel's validator doesn't fill in missing variables with their default value: it relies on the interface to pre-fill every field. Making each caller (the tab, every other extension) responsible for that would be fragile; the request therefore completes every missing variable itself. A caller only supplies what it cares about.

Without an explicit Docker image, the server would keep the old egg's image, potentially incompatible with the new one (wrong Java version, for example). The image is therefore always resolved at request time: the first image declared by the target egg, or a requested image that must be one of those it declares. Only the path used by other extensions can request one; the tab always takes the default.

---

## 5. Reusing native services

The extension reimplements nothing the panel already knows how to do: `ChangesServerEgg` and `UpdatesServerStartup` for the egg, image, command and variables; `ReinstallsServers` for the reinstall; `InitiatesBackups` for the backup; the panel's variable validator for the variables' rules; `Server::validateCurrentState()` for the server's state. A security rule that changes in the panel is thus followed automatically instead of silently diverging.

These are the panel's contracts, resolved from the container, not an extension API. **All of them are used through one class, `Support\PanelActions`**, so that a change of signature in the panel touches one file.

### Server state

The panel's stack refuses a suspended or installing server before the extension is reached, but a request can wait several minutes for its backup. `validateCurrentState()` is therefore called at request time, then again right before the egg change, along with the install-script check (an admin may have turned the install script off meanwhile). A server set to skip install scripts is always refused, even in the failed-reinstall state the panel's `canBeReinstalled()` lets through: the extension never overrides the admin's setting, and the reinstall would not run the new egg's script. For the same reason, execution rechecks that the requester may still switch the server and that the egg is still in the whitelist it came through.

### The node

Before any write, the request checks that the node responds (the same lightweight call the node's admin screen uses to display its state). Without that, the egg would be changed and then the reinstall would fail. This is only a point-in-time check: a failure of the call to Wings is still handled at execution. The answer is cached for 10 seconds on the list route, so a slow node can't hold a PHP worker at every page view.

---

## 6. Full wipe, delegated to the egg's script

An egg change starts from scratch: every file on the server is deleted, with no exception (no preserved `world/` folder). Keeping files from another game or another loader leads to servers that won't start.

The extension has no access to the server's disk, only to Wings' API, and `ReinstallServerService` deletes no file: it reruns the install script on the same volume. The wipe is therefore done by the target egg's install script, as its very first step, in the install container, which already has the right permissions on the server's files. This is a condition for offering an egg, documented in the README. `find /mnt/server -mindepth 1 -delete` rather than an `rm -rf` with globs: hidden files are handled without a fragile pattern, and the mount point itself is never removed.

---

## 7. Asynchronous backup: an event, and a job as safety net

A backup is never synchronous: the panel asks Wings to start it, and its completion arrives later through a callback from Wings. Backup and reinstall therefore can't be chained within the same HTTP request.

The panel reports the end of a backup with an `OperationCompleted` event. The extension keeps the backup's uuid on the request and, when the event comes, finds the waiting request and queues a job at once. The job (`WaitForBackupThenSwitchEggJob`) also polls the backup every 30 seconds for about ten minutes, because an event can be lost or arrive before the request has recorded its backup (a nearly empty server backs up in under a second). The switch itself never runs inside the listener: the listener runs in the request of Wings' callback. The reinstall must not depend on a browser tab left open, and the job gives up after about ten minutes rather than waiting indefinitely.

Free backup slots are computed with the same rule as the panel's Backups tab, then rechecked server-side when the request is made. The safety backup is not locked, so users stay in control of their own backups; the panel's rotation, or the user, may therefore delete it later.

---

## 8. One active request per server, and states that never stay stuck

The `ext_eggswitch_pending_reinstalls` table holds a request's current state; the history lives in the panel's activity log, not in a dedicated audit table.

**Only one active request per server.** MySQL has no portable partial unique index; the rule is therefore enforced by the code. The request locks the **server's** row, which always exists, before looking for an active request: locking an active request that doesn't exist yet would block nothing (or end in a deadlock depending on the isolation level). Execution locks the request, then the server. Cancellation locks only the request. Creation locks the server first but reads active requests without a lock, so no code path takes the two locks in the opposite order (which could deadlock).

**`done` means the install has finished.** After the egg change the request stays `wiping` until the panel reports the end of the reinstall (`OperationCompleted`, `operation = reinstall`), which sets `done` or `failed`. Wings accepting the call only means the install has started. The request also checks the server's real state (install in progress), so a new request can't slip in between.

**Active states must not stay stuck**, otherwise the server would be blocked on a 409. Every anticipated failure is handled, and a hard kill of the process or a lost event is settled by a scheduled command:

- a failure during the egg change (from the move to `wiping` on) marks the request `failed` inside the transaction (so that this status is recorded instead of being rolled back with the rest), then the error is rethrown (the job does not retry it, the request being already `failed`);
- without a backup, a failure before anything could be recorded (a lock timeout, a lost connection) fails the request still `ready_to_wipe` before the error is rethrown: the user was shown an error, so the switch must never run later;
- a Wings connection failure on the path without backup is returned to the interface as the failed request, with its reason, not as a raw error;
- a failure of the call to Wings marks the request `failed`; the egg stays changed, and a manual reinstall remains possible;
- a backup that can't be started, or with no free slot, marks the request `failed`;
- a backup that finished more than 15 minutes before the switch would run (a worker down for hours, a resumed request) fails the request with "ask again" instead of wiping the server: everything written since that backup would be lost;
- when the job has exhausted its attempts, it marks a request still in `waiting_backup` or `ready_to_wipe` as `failed`, and a run of the job (retrying itself) resumes a request left in `ready_to_wipe`, unless its safety backup is older than 15 minutes;
- `eggswitch:recover-stuck`, every five minutes, fails a request left in `ready_to_wipe` (never resumed: the server is never wiped long after the request), resumes or fails one left in `waiting_backup`, by a lost job or event, and settles a `wiping` request whose end was never reported: `done` only if the server is on the target egg **and** an install finished after the wipe began (a manual reinstall during the backup must not count), `failed` otherwise, and never while the server is still installing, up to a cap of 24 hours.

**A cancellation is never overwritten.** The job and the listener read the request without a lock; their transitions are therefore conditional on the expected status (`WHERE status = …`). Without that, a cancellation confirmed to the user could be overwritten, and the server wiped anyway. Cancellation is only accepted before `wiping`: the wipe is irreversible, and the interface must leave no ambiguity about that.

**Failure messages are fixed.** `failed_reason` may be shown to the owner: an exception's raw message can contain SQL or internal details. Only messages written for the user (validation, explicit rejections) go through; the rest goes to the panel's log.

---

## 9. Two independent whitelists

`ext_eggswitch_allowed_eggs` holds two independent lists:

- **Self-service**: the eggs offered in the tab, where the user fills in the variables themselves;
- **For other extensions**: eggs that only make sense when driven by another extension that supplies reliable values itself (a modpack egg whose variables are project and version identifiers, impractical to type by hand).

`requestReinstallForAddon()`, which checks the second list, **is exposed by no HTTP route**. An egg that is only in this list is therefore unreachable from the tab, not just hidden.

The list is in the database, edited through an admin screen, rather than in a file: changing it requires neither a redeploy nor writing a PHP file from a web request, which would be a real code-execution risk. Every change is written to the activity log in the same transaction (no trace, no change). It's created empty, because egg IDs differ from one panel to another: pre-filled IDs would silently target the wrong eggs elsewhere. The admin screen has admins pick the egg from a dropdown rather than type an ID, for the same reason, and the import of an existing list reads it from the database rather than from ids written in the code. No foreign key to eggs: deleting an egg from the panel isn't blocked by the extension, and its entry stays visible so it can be cleaned up.

---

## 10. Rate limits per route group

Read routes are limited to 60 requests per minute, the route that reinstalls to 5 per 6 hours, per user (a switch wipes the server, so a few a day is plenty); every attempt counts, rejected ones included. Cancelling has its own, more generous counter (30 per 60 minutes): five typos in the confirmation of a reinstall must never lock the owner out of cancelling a request that can still wipe the server. The admin routes have their own groups too (60 per minute to read, 30 per minute to write). Laravel's throttle middleware builds its key from the user alone, without the route: without a prefix, the groups would share one counter, and viewing the tab would consume the actions' quota. Each group therefore has its own explicit prefix (`eggswitch-read`, `eggswitch-write`, `eggswitch-cancel`, `eggswitch-admin-read`, `eggswitch-admin-write`).

---

## 11. Native activity log, and its display order

History goes through the panel's activity log (`Activity::event('eggswitch:…')`), visible in the server's Activity tab, rather than through a dedicated audit table. Events written from the job or the listener have no HTTP request: the actor is always set explicitly there (the request's requester), otherwise they would have no actor (displayed as anonymous).

Two limitations remain, both from the panel: it offers no way for an extension to translate its events, so they display under their raw key; and it sorts the log by timestamp to the second, with no tiebreaker, so events from the same second may be displayed out of order. The extension therefore waits one second before writing each event that follows another one of the same request: this fixes the order for its own events, at the cost of a few seconds per request. If the panel orders its log properly someday, `Support\ActivitySpacing` can go.

---

## 12. Interface

Two native screens and one slot, all built with the SDK's components: the **Switch game** server screen, the **Egg Switch** admin screen, and the console banner (slot `server.console.before`). The banner must never break the console: a loading error is silently ignored. It reads when the console opens and when the browser tab regains focus, and loops every 5 seconds only while it has seen a request in progress; it shares the screen's status query, so the two never double the requests.

The tab is hidden when it can't be used: for anyone but the owner and root administrators, and while no egg is offered for self-service. The second rule needs a value the frontend can read without a server context, so the extension has one computed setting, `has_self_service`, evaluated from the whitelist every time it is read (the stored value is ignored). It carries a single boolean and no egg id, since it is readable by any logged-in user. The backend remains the authority: the tab is a convenience, not a guard.

Eggs are grouped by tag, server-side (nests no longer exist): an egg appears under each of its tags, one without any under "Other (no tag)", so the screen selects by egg id and never by group.

During an install the panel answers 409 to every route of the server, a root admin included, so the screen stops calling the extension and falls back to a generic progress panel, then reads everything again when the install completes. `GET /eggs` reports whether the node responds and how many backup slots remain, to grey out the button or checkbox before the click. These values are for display only: everything is rechecked when the request is made.

---

## 13. Use by another extension

Another extension has two ways to depend on Egg Switch. It can declare it in its manifest (`requires.extensions`): the panel then refuses to enable it without Egg Switch, which suits an extension that is useless without it. Or it can leave it optional, as Addon Browser does (whose mods work without it): it checks at run time that Egg Switch is enabled and that the classes it uses exist, and hides the feature otherwise. Either way, it calls `EggWhitelist::isAllowedForAddon()` for the egg it wants to use, `EggSwitchScopeService::canSwitch()` to know whether to offer the action, and `EggSwitchRequestService::requestReinstallForAddon()` to act; no HTTP route leads to the latter. The check queries the database on every call: an egg removed from the list in the meantime is rejected, at the latest by `requestReinstallForAddon()` itself, and again when the switch is about to run.

---

## 14. Tests

The frontend has a Vitest suite (the screens, the banner, the visibility rule). The backend has no automated suite: its security behaviors need a real node, a disposable server and disposable eggs, which a CI runner doesn't have, so they are verified on a dedicated development panel with the checklist in `DEVELOPMENT.md`. Whether by hand or by a scenario script, that verification covers the three outcomes of every authorization (anonymous, refused, allowed), concurrent requests on one server, cancellation against the job, the 409s of the panel's stack during an install, the recovery command, the admin API and the import of a 1.x list.
