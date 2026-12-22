<?php

namespace EggSwitch\Jobs;

use EggSwitch\Models\PendingReinstall;
use EggSwitch\Services\EggSwitchExecutionService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\MaxAttemptsExceededException;
use Illuminate\Queue\TimeoutExceededException;
use Illuminate\Queue\SerializesModels;
use Pterodactyl\Facades\Activity;

/**
 * Waits for the safety backup, then runs the switch.
 *
 * A backup is never synchronous: the panel asks Wings to start it and its end
 * arrives later, through a callback. A queued job rather than a wait in the
 * browser, so the reinstall does not depend on a tab left open. It polls the
 * backup at regular intervals and gives up after about ten minutes. The panel's
 * "backup finished" event dispatches it right away; the delayed dispatch made
 * with the request is the safety net (an event that arrives before the request
 * knows its backup, or is lost, must not leave a request stuck).
 *
 * Every transition is conditional (`WHERE status = …`) and the job may run
 * several times for one request: only one run wins each step. Resuming from
 * `ready_to_wipe` is settled by the execution, where only the run that moves the
 * request to `wiping` starts the reinstall.
 */
class WaitForBackupThenSwitchEggJob implements ShouldQueue
{
    use Dispatchable;
    use InteractsWithQueue;
    use Queueable;
    use SerializesModels;

    /** Releases of 30 seconds each: about ten minutes of waiting. */
    public int $tries = 20;

    /** Oldest finished backup a switch may still rely on. */
    public const MAX_BACKUP_AGE_MINUTES = 15;

    public function __construct(private int $pendingId)
    {
    }

    public function handle(EggSwitchExecutionService $execution): void
    {
        $pending = PendingReinstall::query()->find($this->pendingId);

        if (! $pending || $pending->status === PendingReinstall::STATUS_CANCELLED) {
            return;
        }

        // Left in this state by a previous run: resume, unless
        // the safety backup has grown too old in the meantime (same rule as below).
        if ($pending->status === PendingReinstall::STATUS_READY_TO_WIPE) {
            if ($pending->with_backup && ! $this->backupIsRecent($pending)) {
                PendingReinstall::query()
                    ->whereKey($pending->id)
                    ->where('status', PendingReinstall::STATUS_READY_TO_WIPE)
                    ->update([
                        'status' => PendingReinstall::STATUS_FAILED,
                        'failed_reason' => 'The safety backup is too old, so the game switch was not started. Please ask again.',
                    ]);

                return;
            }

            $this->switch($execution, $pending->id);

            return;
        }

        if ($pending->status !== PendingReinstall::STATUS_WAITING_BACKUP) {
            return;
        }

        $backup = $pending->backup;

        if (! $backup) {
            // Not saved on the request yet (it was just created), or deleted by the user
            // while we waited: no point in waiting for ten minutes.
            if ($pending->backup_id === null && $pending->requested_at->greaterThan(now()->subMinute())) {
                $this->release(30);

                return;
            }

            $this->transitionFromWaitingBackup([
                'status' => PendingReinstall::STATUS_FAILED,
                'failed_reason' => 'The safety backup is no longer available, so the game switch was not started.',
            ]);

            return;
        }

        if (is_null($backup->completed_at)) {
            $this->release(30);

            return;
        }

        if (! $backup->is_successful) {
            $failed = $this->transitionFromWaitingBackup([
                'status' => PendingReinstall::STATUS_FAILED,
                'failed_reason' => 'The safety backup failed, so the game switch was not started.',
            ]);

            if ($failed) {
                Activity::event('eggswitch:backup-failed')
                    ->subject($pending->server)
                    ->actor($pending->requestedBy)
                    ->log();
            }

            return;
        }

        // A worker that was down for a long time would otherwise wipe the server with a
        // backup that misses everything written since: the user has to ask again.
        if ($backup->completed_at->lessThan(now()->subMinutes(self::MAX_BACKUP_AGE_MINUTES))) {
            $this->transitionFromWaitingBackup([
                'status' => PendingReinstall::STATUS_FAILED,
                'failed_reason' => 'The safety backup is too old, so the game switch was not started. Please ask again.',
            ]);

            return;
        }

        // Cancelled in the meantime? The conditional update then touches nothing.
        if (! $this->transitionFromWaitingBackup(['status' => PendingReinstall::STATUS_READY_TO_WIPE])) {
            return;
        }

        $this->switch($execution, $pending->id);
    }

    /**
     * performSwitch() rethrows a failure it has already recorded on the request:
     * retrying the job would only find the request `failed` again, so it stops here.
     */
    private function switch(EggSwitchExecutionService $execution, int $pendingId): void
    {
        try {
            $execution->performSwitch($pendingId);
        } catch (\Throwable $exception) {
            $status = PendingReinstall::query()->whereKey($pendingId)->value('status');
            if ($status !== PendingReinstall::STATUS_FAILED) {
                throw $exception;
            }
        }
    }

    private function backupIsRecent(PendingReinstall $pending): bool
    {
        $completedAt = $pending->backup?->completed_at;

        return $completedAt !== null
            && $completedAt->greaterThanOrEqualTo(now()->subMinutes(self::MAX_BACKUP_AGE_MINUTES));
    }

    /**
     * All attempts used (or an exception that the job cannot recover from): never
     * leave the request stuck in an active state, or the server would answer 409.
     */
    public function failed(\Throwable $exception): void
    {
        // Attempts used up by the polling: the backup really did not finish in time. Any
        // other cause (a database or queue error that kept repeating, a timeout of the
        // job itself) says nothing about the backup.
        $outOfAttempts = $exception instanceof MaxAttemptsExceededException
            && ! $exception instanceof TimeoutExceededException;

        $this->transitionFromWaitingBackup([
            'status' => PendingReinstall::STATUS_FAILED,
            'failed_reason' => $outOfAttempts
                ? 'The safety backup did not finish in time.'
                : 'The game switch could not continue while waiting for the safety backup.',
        ]);

        PendingReinstall::query()
            ->whereKey($this->pendingId)
            ->where('status', PendingReinstall::STATUS_READY_TO_WIPE)
            ->update([
                'status' => PendingReinstall::STATUS_FAILED,
                'failed_reason' => 'The game switch could not start after the safety backup.',
            ]);
    }

    /** @param array<string, mixed> $attributes */
    private function transitionFromWaitingBackup(array $attributes): bool
    {
        return PendingReinstall::query()
            ->whereKey($this->pendingId)
            ->where('status', PendingReinstall::STATUS_WAITING_BACKUP)
            ->update($attributes) === 1;
    }
}
