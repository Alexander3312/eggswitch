# TODO

Known gaps, open questions and ideas for the 2.0 version. Pull requests are welcome; for the open questions (the first list), please open an issue first so the behaviour can be agreed on.

## Open questions and ideas

- **The current egg** stays in the list (badge "Current game") and can be "switched" to, which wipes and reinstalls the same game. Label it "Reinstall" or hide it?
- **Subusers**: only the owner and root administrators can switch. A dedicated permission, attributable to subusers, would be checked in `EggSwitchScopeService` and nowhere else.
- **Restrict eggs by node** (ARM, resources, image availability).
- **"Restore the previous game"** button after a switch (put the old egg back and restore the safety backup).
- **Grouping**: an egg with several tags is repeated under each of them. One category per whitelist entry (pre-filled with the first tag, editable by the admin) would avoid the repeats.
- **Translations**: language files (`loadExtensionTranslations()`, `useExtensionTranslation`) for the screens and the banner, which are English only for now.
- **Admin screen, sorting and filtering**: the headers do not sort and there are no per-column value filters; the screen has one search box, one filter by list ("offered in the tab", "for other extensions", "offered nowhere", "egg deleted") and a "Sort by" choice (egg ID, egg, display name) that sorts the whole list. The SDK table sorts only the page it is shown, which is why the headers do not sort. The egg picker is a flat list sorted by name (tags in brackets): nests are gone and the select has no groups.
- **Switches started by another extension only** (low priority): when the whitelist offers eggs to other extensions only, the "Switch game" tab and the console banner are hidden, so a switch started from that extension cannot be followed or cancelled in Egg Switch.
- **Console banner at rest**: it reads the request when the console opens and when the browser tab regains focus, but does not poll while nothing runs. A switch started elsewhere while the user stays on the console shows up only then. Polling at rest costs one request per open console every few seconds.
- **Admin screen, `description`** is capped at 5,000 characters: a longer description copied from 1.x is kept as is, but its entry can only be saved again once the description is shortened.
- **`ExtensionJobProgress`** instead of (or on top of) the request status, for a progress bar.
- **Activity log**: the panel offers no way to translate an extension's activity events (`eggswitch:...` shows as its raw key).
- **CI**: the backend has no automated suite (its checks need a real node, a disposable server and disposable eggs), so CI runs the frontend checks (typecheck, Vitest, build) and, for PHP, only `php -l` and `composer validate`.
- **Switch rate limit per server**: `/reinstall` allows 5 requests per 6 hours per user, so an owner of several servers shares one counter between them, and a refused request (wrong confirmation name) also counts. A limiter keyed on the server would be fairer.
- **Start of the reinstall**: opening the "Switch game" tab at the very moment a request moves to `wiping`, before the page knows the server is installing, briefly shows "This server cannot be switched right now: it is suspended…" instead of the progress view; it corrects itself within seconds. A neutral "busy" message on that 409 would avoid it.
- **Contract for other extensions**: a public method returning a request's state by id (today a caller reads the model), and returning the `failed` request to the caller of `requestReinstallForAddon()` instead of passing the exception through when the switch without backup fails, so the caller can show the reason.

## Known limits

- **Slow safety backups**: the job waits about ten minutes (20 × 30 s) and then fails the request, even if Wings is still writing the backup (large server, remote storage). 2.0 receives a reliable "backup finished" event, so the job's ceiling could give way to that event plus `eggswitch:recover-stuck`.
- **Safety backup not locked**: it is an ordinary backup, so the panel's rotation or the user may delete it. Users manage their own backups; an optional lock would be a welcome pull request.
- **One-second pauses**: `ActivitySpacing::wait()` always sleeps one second, a few times per request (about 2 to 3 seconds in total, in the HTTP request without a backup, in the shared queue worker otherwise), even when the previous event is old. Sleeping only when the previous event of the request is less than a second old would remove most of it.
