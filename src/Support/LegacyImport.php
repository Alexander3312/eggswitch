<?php

namespace EggSwitch\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * One-time copy of the 1.x (Blueprint) egg whitelist into `ext_eggswitch_allowed_eggs`.
 *
 * Generic: nothing from a given panel is written here, the rows are read from
 * the 1.x table when it exists. Idempotent and merging: an egg already listed in
 * 2.0 is never overwritten (the administrator may have edited the list since),
 * an egg that no longer exists in the panel is skipped and reported. Past
 * requests are never copied. Nothing is dropped except by dropLegacy(), on an
 * explicit request.
 */
class LegacyImport
{
    public const LEGACY_WHITELIST = 'eggswitch_allowed_eggs';

    public const LEGACY_REQUESTS = 'eggswitch_pending_reinstalls';

    private const TARGET = 'ext_eggswitch_allowed_eggs';

    /**
     * The 1.x migrations recorded in the panel's `migrations` table, by the 1.x table
     * they created or changed: once that table is gone, their rows are only clutter.
     */
    private const LEGACY_MIGRATIONS = [
        self::LEGACY_WHITELIST => ['2026_09_26_090001_create_eggswitch_allowed_eggs_table'],
        self::LEGACY_REQUESTS => [
            '2026_09_19_120001_create_eggswitch_pending_reinstalls_table',
            '2026_09_20_140001_add_docker_image_to_eggswitch_pending_reinstalls_table',
        ],
    ];

    /**
     * @return array{status: string, rows: list<array{egg_id: int, label: string, status: string}>, warning?: string}
     *               status: absent (no 1.x table) | unavailable (2.0 table missing) | empty | done | would copy
     */
    public static function run(bool $dryRun): array
    {
        if (! Schema::hasTable(self::LEGACY_WHITELIST)) {
            return ['status' => 'absent', 'rows' => []];
        }
        if (! Schema::hasTable(self::TARGET)) {
            return ['status' => 'unavailable (2.0 table missing)', 'rows' => []];
        }

        $legacy = DB::table(self::LEGACY_WHITELIST)->orderBy('id')->get();
        if ($legacy->isEmpty()) {
            return ['status' => 'empty', 'rows' => []];
        }

        $rows = [];
        $insert = [];
        $existingEggs = DB::table('eggs')->whereIn('id', $legacy->pluck('egg_id'))->pluck('id')->flip();
        $already = DB::table(self::TARGET)->pluck('egg_id')->flip();

        foreach ($legacy as $row) {
            $eggId = (int) $row->egg_id;
            if (! isset($existingEggs[$eggId])) {
                $status = 'skipped (egg deleted)';
            } elseif (isset($already[$eggId])) {
                $status = 'skipped (already in 2.0)';
            } else {
                $status = $dryRun ? 'would copy' : 'copied';
                $insert[] = [
                    'egg_id' => $eggId,
                    'label' => $row->label,
                    'description' => $row->description,
                    'self_service' => (bool) $row->self_service,
                    'for_addon' => (bool) $row->for_addon,
                    'created_at' => $row->created_at ?? now(),
                    'updated_at' => $row->updated_at ?? now(),
                ];
            }
            $rows[] = ['egg_id' => $eggId, 'label' => (string) $row->label, 'status' => $status];
        }

        $report = ['status' => $dryRun ? 'would copy' : 'done', 'rows' => $rows];

        if (! $dryRun && $insert !== []) {
            // insertOrIgnore: the unique index on egg_id settles a race with an
            // administrator adding the same egg at the same time. It also hides any
            // other rejection, hence the count.
            $inserted = DB::table(self::TARGET)->insertOrIgnore($insert);
            if ($inserted < count($insert)) {
                $report['warning'] = (count($insert) - $inserted) . ' row(s) reported as copied were ignored by the database (added meanwhile, or rejected). Check the list in Admin → Egg Switch.';
            }
        }

        return $report;
    }

    /**
     * The 1.x tables that still exist, with their row counts.
     *
     * @return array<string, int>
     */
    public static function legacyTables(): array
    {
        $tables = [];
        foreach ([self::LEGACY_WHITELIST, self::LEGACY_REQUESTS] as $table) {
            if (Schema::hasTable($table)) {
                $tables[$table] = DB::table($table)->count();
            }
        }

        return $tables;
    }

    /**
     * Drops the 1.x tables. The whitelist goes only if every row whose egg still
     * exists is in the 2.0 table; the request history is never read by 2.0, so it
     * goes unconditionally (the command asks for confirmation first).
     *
     * @return array<string, string> by 1.x table name: dropped (N rows) / absent / kept (reason)
     */
    public static function dropLegacy(): array
    {
        $result = [];

        if (! Schema::hasTable(self::LEGACY_WHITELIST)) {
            $result[self::LEGACY_WHITELIST] = 'absent';
        } elseif (self::notFullyImported()) {
            $result[self::LEGACY_WHITELIST] = 'kept (not fully imported)';
        } else {
            $count = DB::table(self::LEGACY_WHITELIST)->count();
            Schema::drop(self::LEGACY_WHITELIST);
            $result[self::LEGACY_WHITELIST] = "dropped ({$count} rows)";
        }

        if (! Schema::hasTable(self::LEGACY_REQUESTS)) {
            $result[self::LEGACY_REQUESTS] = 'absent';
        } else {
            $count = DB::table(self::LEGACY_REQUESTS)->count();
            Schema::drop(self::LEGACY_REQUESTS);
            $result[self::LEGACY_REQUESTS] = "dropped ({$count} rows)";
        }

        $forgotten = self::forgetLegacyMigrations();
        if ($forgotten > 0) {
            $result['migrations'] = "{$forgotten} 1.x rows removed";
        }

        return $result;
    }

    /**
     * Removes the panel's `migrations` rows of the 1.x migrations whose table no longer
     * exists. Bookkeeping only: no table or data is touched.
     *
     * @return int the number of rows removed
     */
    public static function forgetLegacyMigrations(): int
    {
        $names = [];
        foreach (self::LEGACY_MIGRATIONS as $table => $migrations) {
            if (! Schema::hasTable($table)) {
                $names = [...$names, ...$migrations];
            }
        }

        $repository = config('database.migrations');
        $migrationsTable = is_array($repository) ? ($repository['table'] ?? 'migrations') : ($repository ?: 'migrations');

        if ($names === [] || ! Schema::hasTable($migrationsTable)) {
            return 0;
        }

        return DB::table($migrationsTable)->whereIn('migration', $names)->delete();
    }

    private static function notFullyImported(): bool
    {
        if (! Schema::hasTable(self::TARGET)) {
            return true;
        }

        $eggIds = DB::table(self::LEGACY_WHITELIST)->pluck('egg_id');
        $existing = DB::table('eggs')->whereIn('id', $eggIds)->pluck('id');

        return DB::table(self::TARGET)->whereIn('egg_id', $existing)->count() < $existing->count();
    }
}
