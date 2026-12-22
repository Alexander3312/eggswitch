<?php

namespace EggSwitch\Services;

use EggSwitch\Models\PendingReinstall;
use EggSwitch\Support\ActivitySpacing;
use EggSwitch\Support\PanelActions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Pterodactyl\Facades\Activity;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

/**
 * Executes a request: changes the server's egg, then asks the panel to
 * reinstall it. Never called directly by a controller: only
 * EggSwitchRequestService (no backup) or the job (backup done) call it.
 *
 * Everything that matters is rechecked HERE, not trusted from the request: with
 * a safety backup, several minutes can separate the two. State of the server,
 * the requester's right on it and the egg's presence in the whitelist.
 *
 * After the egg change, the request stays `wiping` until the panel reports the
 * end of the reinstall (see Listeners\HandleServerOperation): Wings accepting
 * the call only means the install has started.
 */
class EggSwitchExecutionService
{
    public function __construct(
        private readonly PanelActions $panel,
        private readonly EggSwitchScopeService $scope,
    ) {
    }

    /**
     * The request must be `ready_to_wipe`. Already cancelled, or taken by another
     * run (`wiping`, `done`, `failed`): nothing happens.
     *
     * @throws \Throwable the failure that was recorded on the request
     */
    public function performSwitch(int $pendingId): void
    {
        ActivitySpacing::wait();

        $failure = null;
        $claimed = false;

        // One transaction around the lock, the `wiping` status and the egg change. A
        // failure inside it is caught here and recorded as `failed` BEFORE the
        // transaction commits: otherwise the status would be rolled back together with
        // the rest and the request would be stuck.
        DB::transaction(function () use ($pendingId, &$failure, &$claimed) {
            // Lock order: the request, then the server (creation locks the server only).
            $pending = PendingReinstall::query()->lockForUpdate()->findOrFail($pendingId);

            // A cancellation confirmed to the user must never be overwritten.
            if ($pending->status === PendingReinstall::STATUS_CANCELLED) {
                return;
            }

            // Another run (the delayed job and the one the backup event dispatches can
            // overlap) already took it, or it already ended: nothing left to do, and not
            // an error. This run does not claim the request, so it never calls Wings (see
            // after the transaction).
            if (in_array($pending->status, [
                PendingReinstall::STATUS_WIPING,
                PendingReinstall::STATUS_DONE,
                PendingReinstall::STATUS_FAILED,
            ], true)) {
                return;
            }

            if ($pending->status !== PendingReinstall::STATUS_READY_TO_WIPE) {
                throw new ConflictHttpException("The request has an unexpected status for execution: {$pending->status}.");
            }

            $server = null;

            // Everything from here on is recorded as a failure if it throws: a request left
            // `ready_to_wipe` would otherwise be picked up again later.
            try {
                $pending->update(['status' => PendingReinstall::STATUS_WIPING]);

                // Only the run that moved the request to `wiping` may start the reinstall:
                // a run that waited on the lock and then found `wiping` must not start a
                // second one, nor record a failure on a request it does not own.
                $claimed = true;

                $server = $pending->server()->lockForUpdate()->firstOrFail();

                $server->validateCurrentState();

                // The requester must still be allowed (the server may have changed hands).
                $requester = $pending->requestedBy;
                if (! $requester || ! $this->scope->canSwitch($requester, $server)) {
                    throw new ConflictHttpException('The requester can no longer switch this server.');
                }

                // The egg may have been removed from the list while the backup was pending.
                if (! EggSwitchRequestService::isEggAllowed($pending->target_egg_id, $pending->source)) {
                    throw new ConflictHttpException('This game is no longer available for switching.');
                }

                // An admin may have turned the install script off while the backup was
                // pending: the reinstall would then not run the new egg's script. Same
                // rule as at request time: skip_scripts always refuses, whatever the state.
                if ($server->skip_scripts || ! $server->canBeReinstalled()) {
                    throw new ConflictHttpException('This server cannot be reinstalled in its current state.');
                }

                // The egg's images may have been edited since the request: an image it no
                // longer declares falls back to the egg's first one (the panel's default).
                $egg = $pending->targetEgg;
                $dockerImage = in_array($pending->docker_image, array_values($egg->docker_images ?? []), true)
                    ? $pending->docker_image
                    : null;

                // Nested transaction: a validation failure on the variables must also
                // roll back the egg change (a server on the new egg without a reinstall,
                // running the new egg on the old one's files).
                DB::transaction(function () use ($server, $pending, $egg, $dockerImage) {
                    $server = $this->panel->changeEgg($server, $egg, $dockerImage);

                    if (! empty($pending->environment)) {
                        $this->panel->applyUserVariables($server, $pending->environment);
                    }
                });
            } catch (\Throwable $exception) {
                // Conditional write: a deadlock or a lost connection rolls back the whole
                // transaction (the `wiping` status and the lock with it), so a cancellation
                // may land before this write and must not be overwritten.
                $recorded = PendingReinstall::query()
                    ->whereKey($pendingId)
                    ->whereIn('status', [PendingReinstall::STATUS_READY_TO_WIPE, PendingReinstall::STATUS_WIPING])
                    ->update([
                        'status' => PendingReinstall::STATUS_FAILED,
                        // Only messages written for the user go through; anything else (SQL,
                        // paths…) goes to the panel's log.
                        'failed_reason' => $exception instanceof ValidationException || $exception instanceof HttpExceptionInterface
                            ? 'The game switch failed: '.$exception->getMessage()
                            : 'The game switch failed while applying the new settings.',
                    ]);

                Log::error('eggswitch: egg change failed', ['pending_id' => $pendingId, 'exception' => $exception]);

                if ($recorded && $server) {
                    Activity::event('eggswitch:egg-change-failed')
                        ->subject($server)
                        ->actor($pending->requestedBy)
                        ->log();
                }

                $failure = $exception;

                return;
            }

            Activity::event('eggswitch:egg-changed')
                ->subject($server)
                ->actor($pending->requestedBy)
                ->property(['new_egg_id' => $pending->target_egg_id])
                ->log();
        });

        if ($failure) {
            throw $failure;
        }

        if (! $claimed) {
            return;
        }

        // Outside the transaction: the call to Wings must not hold the locks. The egg is
        // already changed, so any failure from here on (the re-read included) is
        // recorded, or the request would stay `wiping` until recover-stuck.
        $pending = null;
        $server = null;

        try {
            $pending = PendingReinstall::query()->findOrFail($pendingId);
            if ($pending->status !== PendingReinstall::STATUS_WIPING) {
                return;
            }

            $server = $pending->server;

            ActivitySpacing::wait();

            $this->panel->reinstall($server);
        } catch (\Throwable $exception) {
            // The egg stays changed; a manual reinstall remains possible. Conditional on
            // `wiping`: the end of a request is never overwritten.
            $recorded = PendingReinstall::query()
                ->whereKey($pendingId)
                ->where('status', PendingReinstall::STATUS_WIPING)
                ->update([
                    'status' => PendingReinstall::STATUS_FAILED,
                    'failed_reason' => $exception instanceof DaemonConnectionException
                        ? 'The server\'s node could not be reached while starting the reinstall.'
                        : 'The reinstall could not be started.',
                ]);

            Log::error('eggswitch: reinstall failed', ['pending_id' => $pendingId, 'exception' => $exception]);

            if ($recorded && $server) {
                Activity::event('eggswitch:reinstall-failed')
                    ->subject($server)
                    ->actor($pending->requestedBy)
                    ->log();
            }

            throw $exception;
        }

        // Still `wiping`: the end of the install is reported by the panel.
        Activity::event('eggswitch:reinstall')
            ->subject($server)
            ->actor($pending->requestedBy)
            ->log();
    }
}
