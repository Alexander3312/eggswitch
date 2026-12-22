<?php

namespace EggSwitch\Listeners;

use EggSwitch\Jobs\WaitForBackupThenSwitchEggJob;
use EggSwitch\Models\PendingReinstall;
use Pterodactyl\Events\Server\OperationCompleted;
use Pterodactyl\Facades\Activity;
use Pterodactyl\Models\Server;

/**
 * Reacts to the panel's "operation completed" events (sent after commit, on
 * success and on failure).
 *
 * - `backup`: the safety backup of a waiting request is over. The job is
 *   dispatched at once instead of waiting for its next poll. The switch itself
 *   never runs here: this handler runs inside the request of Wings' callback.
 * - `reinstall`: the new game's install script has finished. The request, kept
 *   `wiping` since the reinstall was launched, becomes `done` or `failed`.
 *
 * An event that matches nothing is ignored (a backup or reinstall that has
 * nothing to do with a request). Transitions are conditional: they never
 * overwrite a state decided elsewhere.
 */
class HandleServerOperation
{
    public function __invoke(OperationCompleted $event): void
    {
        match ($event->operation) {
            'backup' => $this->backupCompleted($event),
            'reinstall' => $this->reinstallCompleted($event),
            default => null,
        };
    }

    private function backupCompleted(OperationCompleted $event): void
    {
        $id = PendingReinstall::query()
            ->where('backup_uuid', $event->resourceUuid)
            ->where('status', PendingReinstall::STATUS_WAITING_BACKUP)
            ->value('id');

        if ($id !== null) {
            WaitForBackupThenSwitchEggJob::dispatch($id);
        }
    }

    private function reinstallCompleted(OperationCompleted $event): void
    {
        $server = Server::query()->where('uuid', $event->serverUuid)->first();
        if (! $server) {
            return;
        }

        $pending = PendingReinstall::query()
            ->where('server_id', $server->id)
            ->where('status', PendingReinstall::STATUS_WIPING)
            ->latest('id')
            ->first();

        if (! $pending) {
            return;
        }

        $updated = PendingReinstall::query()
            ->whereKey($pending->id)
            ->where('status', PendingReinstall::STATUS_WIPING)
            ->update($event->successful
                ? ['status' => PendingReinstall::STATUS_DONE]
                : [
                    'status' => PendingReinstall::STATUS_FAILED,
                    'failed_reason' => 'The new game\'s install script failed. The server stays on the new game: reinstall it from the Settings tab.',
                ]);

        if ($updated === 1) {
            Activity::event($event->successful ? 'eggswitch:completed' : 'eggswitch:install-failed')
                ->subject($server)
                ->actor($pending->requestedBy)
                ->log();
        }
    }
}
