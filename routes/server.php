<?php

use EggSwitch\Http\Controllers\EggSwitchController;
use Illuminate\Support\Facades\Route;

// Final URLs: /api/client/servers/{server}/extensions/eggswitch/<path>. The panel's
// stack authenticates (session, 2FA), answers 404 when the user has no access to
// the server and refuses a suspended or installing server; it authorizes nothing
// about switching the egg, so EVERY action starts with
// EggSwitchScopeService::assertCanSwitch() (reads included).
// The third throttle parameter is an explicit key prefix: without it, Laravel
// shares one counter per user across every throttle:N,M group, and viewing the
// tab would consume the quota of the actions.
Route::middleware('throttle:60,1,eggswitch-read')->group(function () {
    Route::get('/eggs', [EggSwitchController::class, 'eggs'])->name('eggs');
    Route::get('/status', [EggSwitchController::class, 'status'])->name('status');
});

// A destructive action that triggers a Wings action: much stricter limit. Every
// attempt counts, rejected ones included.
Route::post('/reinstall', [EggSwitchController::class, 'reinstall'])
    ->middleware('throttle:5,360,eggswitch-write')
    ->name('reinstall');

// Its own counter: five typos in the confirmation of a reinstall must never lock the
// owner out of cancelling a request that can still wipe the server.
Route::post('/cancel', [EggSwitchController::class, 'cancel'])
    ->middleware('throttle:30,60,eggswitch-cancel')
    ->name('cancel');
