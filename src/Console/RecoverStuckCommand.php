<?php

namespace EggSwitch\Console;

use EggSwitch\Jobs\WaitForBackupThenSwitchEggJob;
use EggSwitch\Models\PendingReinstall;
use Illuminate\Console\Command;
use Pterodactyl\Models\Server;

/**
 * Safety net for requests that would stay in an active state forever (a killed
 * process, a lost job, an event that never came), which would answer 409 to every
 * new request on the server. Scheduled every few minutes by the provider.
 */
class RecoverStuckCommand extends Command
{
    protected $signature = 'eggswitch:recover-stuck';

    protected $description = 'Unblock Egg Switch requests stuck in an active state';

    /** The job gives up after about ten minutes: this only covers a job that was lost. */
    private const WAITING_BACKUP_MINUTES = 20;

    /** `ready_to_wipe` only lasts the time of the switch itself: past this, it was interrupted. */
    private const READY_TO_WIPE_MINUTES = 5;

    /** The longest an install script is given before the request is settled. */
    private const WIPING_MINUTES = 120;

    /** A reinstall whose end never gets reported: the request stops blocking the server. */
    private const WIPING_HARD_CAP_HOURS = 24;

    public function handle(): int
    {
        $failed = 0;
        $resumed = 0;
        $settled = 0;

        PendingReinstall::query()
            ->where('status', PendingReinstall::STATUS_WAITING_BACKUP)
            ->where('requested_at', '<', now()->subMinutes(self::WAITING_BACKUP_MINUTES))
            ->get()
            ->each(function (PendingReinstall $pending) use (&$failed, &$resumed) {
                // The backup is fine and only the job (or the event) was lost: hand it back
                // to the job, which still refuses a backup older than its age limit.
                if ($pending->backup?->completed_at !== null && $pending->backup->is_successful) {
                    WaitForBackupThenSwitchEggJob::dispatch($pending->id);
                    $resumed++;

                    return;
                }

                $failed += $this->transition($pending, PendingReinstall::STATUS_WAITING_BACKUP, [
                    'status' => PendingReinstall::STATUS_FAILED,
                    'failed_reason' => 'The safety backup did not finish in time.',
                ]);
            });

        PendingReinstall::query()
            ->where('status', PendingReinstall::STATUS_READY_TO_WIPE)
            ->where('updated_at', '<', now()->subMinutes(self::READY_TO_WIPE_MINUTES))
            ->get()
            ->each(function (PendingReinstall $pending) use (&$failed) {
                // Never resumed: the server would be wiped long after the request, possibly
                // after the user was shown an error (a switch without backup that crashed
                // mid-request). The request is failed and the server left untouched.
                $failed += $this->transition($pending, PendingReinstall::STATUS_READY_TO_WIPE, [
                    'status' => PendingReinstall::STATUS_FAILED,
                    'failed_reason' => 'The game switch was interrupted before it started. Nothing was changed; please ask again.',
                ]);
            });

        PendingReinstall::query()
            ->where('status', PendingReinstall::STATUS_WIPING)
            ->where('updated_at', '<', now()->subMinutes(self::WIPING_MINUTES))
            ->with('server')
            ->get()
            ->each(function (PendingReinstall $pending) use (&$settled) {
                $server = $pending->server;

                // Still installing: leave it alone, up to a hard cap. Past it the request
                // is failed without touching the server (which Wings never reported on).
                if ($server && $server->status === Server::STATUS_INSTALLING) {
                    if ($pending->updated_at->lessThan(now()->subHours(self::WIPING_HARD_CAP_HOURS))) {
                        $settled += $this->transition($pending, PendingReinstall::STATUS_WIPING, [
                            'status' => PendingReinstall::STATUS_FAILED,
                            'failed_reason' => 'The reinstall never reported its end. Check the server.',
                        ]);
                    }

                    return;
                }

                // The switch went through (end of the reinstall missed, event lost) only
                // if the server is on the target egg AND an install finished after the
                // wipe began (`updated_at` = the move to `wiping`), not merely after the
                // request: a manual reinstall during the backup must not count.
                $installedSince = $server !== null
                    && $server->egg_id === $pending->target_egg_id
                    && $server->installed_at !== null
                    && $server->installed_at->greaterThanOrEqualTo($pending->updated_at)
                    && ! in_array($server->status, [Server::STATUS_INSTALL_FAILED, Server::STATUS_REINSTALL_FAILED], true);

                $settled += $this->transition($pending, PendingReinstall::STATUS_WIPING, $installedSince
                    ? ['status' => PendingReinstall::STATUS_DONE]
                    : [
                        'status' => PendingReinstall::STATUS_FAILED,
                        'failed_reason' => 'The game switch was interrupted. Check the server and reinstall it if needed.',
                    ]);
            });

        $this->info("Requests failed: {$failed}, resumed: {$resumed}, settled: {$settled}.");

        return self::SUCCESS;
    }

    /** @param array<string, mixed> $attributes */
    private function transition(PendingReinstall $pending, string $from, array $attributes): int
    {
        return PendingReinstall::query()
            ->whereKey($pending->id)
            ->where('status', $from)
            ->update($attributes);
    }
}
