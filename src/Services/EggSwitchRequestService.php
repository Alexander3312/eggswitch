<?php

namespace EggSwitch\Services;

use EggSwitch\Jobs\WaitForBackupThenSwitchEggJob;
use EggSwitch\Models\PendingReinstall;
use EggSwitch\Support\ActivitySpacing;
use EggSwitch\Support\EggWhitelist;
use EggSwitch\Support\PanelActions;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Validation\ValidationException;
use Pterodactyl\Exceptions\DisplayException;
use Pterodactyl\Facades\Activity;
use Pterodactyl\Models\Egg;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Symfony\Component\HttpKernel\Exception\HttpException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\Exception\ServiceUnavailableHttpException;

/**
 * SINGLE entry point for any egg switch request, whether it comes from this
 * extension's HTTP controller or from another extension of the panel (a
 * one-click modpack installer, for example).
 *
 * Non-negotiable rule: no distinction between a normal HTTP call and a direct
 * call from another extension. Every caller goes through here rather than
 * touching the panel's services itself and gets no shortcut: same
 * authorization (always with the user ACTUALLY authenticated for the request),
 * same whitelist check (the list dedicated to extensions: a third-party
 * extension can only target eggs allowed here, it cannot extend the list), same
 * variable filter and same validation, same server-state checks.
 *
 * The two public methods differ only in the whitelist checked, everything else
 * is one private method: a rule added there applies to both.
 *
 * The execution (egg change then reinstall) is EggSwitchExecutionService,
 * called immediately without a backup, or later by the job once the backup is
 * done.
 */
class EggSwitchRequestService
{
    public function __construct(
        private readonly EggSwitchScopeService $scope,
        private readonly EggSwitchExecutionService $execution,
        private readonly PanelActions $panel,
    ) {
    }

    public function isNodeReachable(Server $server): bool
    {
        return $this->panel->isNodeReachable($server);
    }

    /** @return Builder<PendingReinstall> */
    public function activePendingFor(Server $server): Builder
    {
        return PendingReinstall::query()
            ->where('server_id', $server->id)
            ->whereIn('status', PendingReinstall::ACTIVE_STATUSES);
    }

    /**
     * Self-service request: the egg must be in the self-service whitelist.
     *
     * @param  array<string, mixed>  $environment  values for the variables the user may edit
     */
    public function requestReinstall(
        User $user,
        Server $server,
        int $eggId,
        string $confirmServerName,
        bool $withBackup,
        array $environment,
    ): PendingReinstall {
        return $this->handleReinstallRequest(
            $user,
            $server,
            $eggId,
            $confirmServerName,
            $withBackup,
            $environment,
            null,
            PendingReinstall::SOURCE_SELF_SERVICE,
        );
    }

    /**
     * Request made by ANOTHER extension: the egg must be in the "for other
     * extensions" whitelist, and may come with a Docker image (checked against
     * those the egg declares). Exposed by no HTTP route.
     *
     * @param  array<string, mixed>  $environment
     */
    public function requestReinstallForAddon(
        User $user,
        Server $server,
        int $eggId,
        string $confirmServerName,
        bool $withBackup,
        array $environment,
        ?string $dockerImage = null,
    ): PendingReinstall {
        return $this->handleReinstallRequest(
            $user,
            $server,
            $eggId,
            $confirmServerName,
            $withBackup,
            $environment,
            $dockerImage,
            PendingReinstall::SOURCE_ADDON,
        );
    }

    /**
     * @param  array<string, mixed>  $environment
     */
    private function handleReinstallRequest(
        User $user,
        Server $server,
        int $eggId,
        string $confirmServerName,
        bool $withBackup,
        array $environment,
        ?string $dockerImage,
        string $source,
    ): PendingReinstall {
        // Authorization first, on the server as loaded by the caller from the database.
        $this->scope->assertCanSwitch($user, $server);

        // Refuses a suspended server, a node in maintenance, an install, a restore or
        // a transfer in progress, or a first install that failed.
        $server->validateCurrentState();

        // The confirmation is rechecked here: a field filled in the interface does not
        // protect against a direct call.
        // (trimmed on both sides: the panel trims what it receives.)
        if (! hash_equals(trim($server->name), trim($confirmServerName))) {
            throw new HttpException(422, 'The confirmation name does not match the server name.');
        }

        if (! self::isEggAllowed($eggId, $source)) {
            throw new HttpException(422, 'This game is not available for switching.');
        }

        $egg = Egg::query()->findOrFail($eggId);
        $dockerImage = $this->resolveDockerImage($egg, $dockerImage);

        // A server whose admin set it to skip install scripts is always refused: the
        // reinstall would not run the new egg's script, and the admin's flag is never
        // overridden. (The panel's canBeReinstalled() lets it through after a failed
        // reinstall, hence the explicit check.)
        if ($server->skip_scripts || ! $server->canBeReinstalled()) {
            throw new ConflictHttpException('This server cannot be reinstalled in its current state.');
        }

        // A point-in-time check: without it the egg would be changed and then the
        // reinstall would fail. A failure of the call to Wings is still handled at
        // execution.
        if (! $this->panel->isNodeReachable($server)) {
            throw new ServiceUnavailableHttpException(null, 'This server\'s node is currently unreachable. Try again later.');
        }

        // Only the variables the user may edit and see; complete every missing one with
        // its default (the panel's validator does not: it relies on the interface to
        // pre-fill every field), then validate BEFORE anything happens, so an invalid
        // value is rejected right away and not after a backup of several minutes.
        $editable = $egg->variables()
            ->where('user_editable', true)
            ->where('user_viewable', true)
            ->get(['env_variable', 'default_value']);

        $environment = $editable->mapWithKeys(fn ($variable) => [
            $variable->env_variable => array_key_exists($variable->env_variable, $environment)
                ? $environment[$variable->env_variable]
                : $variable->default_value,
        ])->all();

        // Variables are plain values: an array or an object passes some egg rules (a
        // bare `nullable`, for one) and would only fail at execution, possibly after the
        // backup. The HTTP route already enforces strings; this covers every caller.
        foreach ($environment as $key => $value) {
            if ($value !== null && ! is_scalar($value)) {
                throw new HttpException(422, "The value of {$key} must be text or a number.");
            }
        }

        $this->panel->validateUserVariables($egg, $environment);

        $pending = DB::transaction(function () use ($server, $egg, $source, $environment, $dockerImage, $withBackup, $user) {
            // Lock the SERVER's row (it always exists) BEFORE looking for an active
            // request: locking an active request that does not exist yet would block
            // nothing, and two simultaneous requests would both go through.
            Server::query()->whereKey($server->id)->lockForUpdate()->first();

            if ($this->activePendingFor($server)->exists()) {
                throw new ConflictHttpException('A reinstall is already pending or in progress for this server.');
            }

            // An install started outside Egg Switch (or one whose end was not reported
            // yet) leaves no active request: the server's real state is checked too.
            if ($server->fresh()?->status === Server::STATUS_INSTALLING) {
                throw new ConflictHttpException('This server is already being installed.');
            }

            $pending = PendingReinstall::query()->create([
                'server_id' => $server->id,
                'target_egg_id' => $egg->id,
                'source' => $source,
                'docker_image' => $dockerImage,
                'environment' => $environment,
                'with_backup' => $withBackup,
                'status' => $withBackup
                    ? PendingReinstall::STATUS_WAITING_BACKUP
                    : PendingReinstall::STATUS_READY_TO_WIPE,
                'requested_by' => $user->id,
                'requested_at' => now(),
            ]);

            Activity::event('eggswitch:reinstall-requested')
                ->subject($server)
                ->actor($user)
                ->property(['target_egg_id' => $egg->id, 'with_backup' => $withBackup])
                ->log();

            return $pending;
        });

        if ($withBackup) {
            $this->startSafetyBackup($pending, $server, $user);
        } else {
            try {
                $this->execution->performSwitch($pending->id);
            } catch (\Throwable $exception) {
                // A failure before the switch could record anything (lock timeout, lost
                // connection) leaves the request `ready_to_wipe`: fail it now, so it is
                // never run later behind the user's back. A recorded failure is untouched.
                $failed = PendingReinstall::query()
                    ->whereKey($pending->id)
                    ->where('status', PendingReinstall::STATUS_READY_TO_WIPE)
                    ->update([
                        'status' => PendingReinstall::STATUS_FAILED,
                        'failed_reason' => 'The game switch could not be started. Nothing was changed; please ask again.',
                    ]);

                // The controller answers with the failed request rather than the error,
                // and the execution only logs the failures it records itself: this one
                // would otherwise leave no trace.
                if ($failed === 1) {
                    Log::error('eggswitch: switch could not start', ['pending_id' => $pending->id, 'exception' => $exception]);
                }

                throw $exception;
            }
        }

        return $pending->fresh();
    }

    /**
     * The panel starts the backup and its completion arrives later, through a
     * callback from Wings: a backup can never be chained with the reinstall in the
     * same HTTP request. The job (and the panel's backup event) takes over.
     */
    private function startSafetyBackup(PendingReinstall $pending, Server $server, User $user): void
    {
        if (! $this->panel->hasBackupSlot($server)) {
            $this->failBeforeBackup($pending, $server, $user, 'No backup slot is available on this server.');

            throw new HttpException(422, 'No backup slot is available on this server.');
        }

        try {
            $backup = $this->panel->startBackup($server, 'Before game switch (eggswitch)');
        } catch (\Throwable $exception) {
            // Fixed message: the raw one may contain SQL or internal details.
            $this->failBeforeBackup($pending, $server, $user, 'Unable to start the safety backup.');

            // Messages written for the user (limit reached, throttle, validation) go
            // through; anything else (Wings, SQL…) is logged and replaced.
            if ($exception instanceof HttpExceptionInterface || $exception instanceof DisplayException || $exception instanceof ValidationException) {
                throw $exception;
            }

            Log::error('eggswitch: unable to start the safety backup', ['pending_id' => $pending->id, 'exception' => $exception]);

            throw new HttpException(503, 'Unable to start the safety backup.');
        }

        // The backup may already be finished by the time this runs (the event handler
        // then finds no request yet): the job below is the safety net for that case.
        $pending->update(['backup_id' => $backup->id, 'backup_uuid' => $backup->uuid]);

        ActivitySpacing::wait();
        Activity::event('eggswitch:backup-started')
            ->subject($server)
            ->actor($user)
            ->property(['backup_id' => $backup->id])
            ->log();

        WaitForBackupThenSwitchEggJob::dispatch($pending->id)->delay(now()->addSeconds(15));
    }

    /**
     * Records the failure and writes `eggswitch:backup-failed`, the same event as a
     * backup that fails later, so every failed request leaves a trace in the activity log.
     */
    private function failBeforeBackup(PendingReinstall $pending, Server $server, User $user, string $reason): void
    {
        $failed = PendingReinstall::query()
            ->whereKey($pending->id)
            ->where('status', PendingReinstall::STATUS_WAITING_BACKUP)
            ->update(['status' => PendingReinstall::STATUS_FAILED, 'failed_reason' => $reason]);

        if ($failed !== 1) {
            Log::warning('eggswitch: request left its initial state before the backup could be refused', ['pending_id' => $pending->id]);

            return;
        }

        ActivitySpacing::wait();
        Activity::event('eggswitch:backup-failed')
            ->subject($server)
            ->actor($user)
            ->log();
    }

    /**
     * The Docker image is always resolved when the request is made: without an
     * explicit one the server would keep the previous egg's image, potentially
     * incompatible with the new one (wrong Java version, for example). A requested
     * image (extension path only) must be one the egg declares.
     */
    private function resolveDockerImage(Egg $egg, ?string $dockerImage): string
    {
        $allowed = array_values($egg->docker_images ?? []);

        if ($dockerImage !== null) {
            if (! in_array($dockerImage, $allowed, true)) {
                throw new HttpException(422, 'This Docker image is not offered by the target egg.');
            }

            return $dockerImage;
        }

        $default = Arr::first($allowed);
        if (! $default) {
            throw new HttpException(422, 'The target egg does not declare any Docker image.');
        }

        return $default;
    }

    /**
     * Cancellation is only accepted before `wiping`: the wipe is irreversible.
     *
     * @throws \Illuminate\Auth\Access\AuthorizationException
     */
    public function cancel(User $user, Server $server): PendingReinstall
    {
        $this->scope->assertCanSwitch($user, $server);

        $pending = DB::transaction(function () use ($server) {
            // Only the request is locked: the creation locks the server first but
            // reads the active requests without a lock, so no path takes the two
            // locks in opposite orders.
            $pending = $this->activePendingFor($server)->lockForUpdate()->first();

            if (! $pending) {
                throw new HttpException(404, 'No pending request for this server.');
            }

            if (! $pending->isCancellable()) {
                throw new ConflictHttpException('This request can no longer be cancelled because the server files are already being deleted.');
            }

            $pending->update([
                'status' => PendingReinstall::STATUS_CANCELLED,
                'cancelled_at' => now(),
            ]);

            return $pending;
        });

        Activity::event('eggswitch:cancelled')->subject($server)->actor($user)->log();

        return $pending->fresh();
    }

    /** Whether the egg is in the whitelist the request came through. */
    public static function isEggAllowed(int $eggId, string $source): bool
    {
        return $source === PendingReinstall::SOURCE_ADDON
            ? EggWhitelist::isAllowedForAddon($eggId)
            : EggWhitelist::isAllowed($eggId);
    }
}
