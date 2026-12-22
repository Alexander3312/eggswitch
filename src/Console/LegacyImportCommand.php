<?php

namespace EggSwitch\Console;

use EggSwitch\Support\LegacyImport;
use Illuminate\Console\Command;

class LegacyImportCommand extends Command
{
    protected $signature = 'eggswitch:legacy-import {--dry-run : Only show what would be copied} {--drop-legacy : Drop the 1.x tables (whitelist once imported, request history)}';

    protected $description = 'Import the Blueprint (1.x) Egg Switch egg whitelist into the 2.0 extension table';

    public function handle(): int
    {
        $dryRun = (bool) $this->option('dry-run');
        $report = LegacyImport::run($dryRun);

        if ($report['rows'] === []) {
            $this->line('1.x whitelist: ' . $report['status']);
        } else {
            $this->table(
                ['egg id', 'label', 'status'],
                array_map(fn ($r) => [$r['egg_id'], $r['label'], $r['status']], $report['rows'])
            );
        }

        if (isset($report['warning'])) {
            $this->warn($report['warning']);
        }

        if ($this->option('drop-legacy')) {
            if ($dryRun) {
                $this->warn('--drop-legacy ignored with --dry-run.');

                return self::SUCCESS;
            }

            $tables = LegacyImport::legacyTables();
            if ($tables === []) {
                $this->line('No 1.x table to drop.');

                // 1.x tables dropped by hand leave their rows in the panel's
                // `migrations` table.
                $forgotten = LegacyImport::forgetLegacyMigrations();
                if ($forgotten > 0) {
                    $this->line("migrations: {$forgotten} 1.x rows removed");
                }

                return self::SUCCESS;
            }

            foreach ($tables as $table => $count) {
                $this->line("{$table}: {$count} rows");
            }
            if ($this->confirm('Drop these 1.x tables? The whitelist goes only if every entry whose egg still exists is in the new list, but an entry skipped as "already in 2.0" is lost with it. The request history goes unconditionally. This cannot be undone.', false)) {
                foreach (LegacyImport::dropLegacy() as $table => $outcome) {
                    $this->line("{$table}: {$outcome}");
                }
            } else {
                $this->line('Nothing dropped.');
            }
        }

        return self::SUCCESS;
    }
}
