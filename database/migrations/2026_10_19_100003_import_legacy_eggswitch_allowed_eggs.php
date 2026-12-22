<?php

use EggSwitch\Support\LegacyImport;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Log;

// On the first enable, the panel runs the migrations before it registers the
// extension's autoloader, so the class is loaded by hand. It only uses Laravel.
if (! class_exists(LegacyImport::class)) {
    require_once __DIR__ . '/../../src/Support/LegacyImport.php';
}

return new class extends Migration {
    /**
     * Copies the egg whitelist of the 1.x (Blueprint) version, if its table exists.
     * Never deletes anything and never overwrites an egg already listed in 2.0
     * (see LegacyImport). The import is optional: an odd 1.x table must not block
     * the panel's migrations, so a failure is logged and the command can be run later.
     */
    public function up(): void
    {
        try {
            LegacyImport::run(false);
        } catch (\Throwable $exception) {
            Log::warning('eggswitch: the import of the 1.x egg list failed; run `php artisan eggswitch:legacy-import --dry-run` to see why.', ['exception' => $exception]);
        }
    }

    public function down(): void
    {
        // Nothing to undo: the 1.x tables are left untouched.
    }
};
