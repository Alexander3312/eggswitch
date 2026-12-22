<?php

use EggSwitch\Http\Controllers\AllowedEggController;
use Illuminate\Support\Facades\Route;

// Final URLs: /api/admin/extensions/eggswitch/<path>. Root administrators only: the
// panel's admin API group refuses everyone else, and every action checks it again.
// The third throttle parameter is an explicit key prefix: without it, Laravel shares
// one counter per user across every throttle:N,M group.
Route::get('/allowed-eggs', [AllowedEggController::class, 'index'])
    ->middleware('throttle:60,1,eggswitch-admin-read')
    ->name('allowed-eggs.index');

Route::middleware('throttle:30,1,eggswitch-admin-write')->group(function () {
    // Creates the entry of an egg, or replaces it when the egg is already listed.
    Route::post('/allowed-eggs', [AllowedEggController::class, 'store'])->name('allowed-eggs.store');
    Route::put('/allowed-eggs/{allowedEgg}', [AllowedEggController::class, 'update'])->whereNumber('allowedEgg')->name('allowed-eggs.update');
    Route::delete('/allowed-eggs/{allowedEgg}', [AllowedEggController::class, 'destroy'])->whereNumber('allowedEgg')->name('allowed-eggs.destroy');
});
