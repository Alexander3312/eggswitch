<?php

namespace EggSwitch\Support;

use Illuminate\Support\Collection;
use Pterodactyl\Contracts\Backups\InitiatesBackups;
use Pterodactyl\Contracts\Servers\ChangesServerEgg;
use Pterodactyl\Contracts\Servers\ReinstallsServers;
use Pterodactyl\Contracts\Servers\UpdatesServerDockerImage;
use Pterodactyl\Contracts\Servers\UpdatesServerStartup;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Pterodactyl\Facades\Daemon;
use Pterodactyl\Models\Backup;
use Pterodactyl\Models\Egg;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;
use Pterodactyl\Services\Servers\VariableValidatorService;

/**
 * The ONLY place where the extension talks to the panel's own services: the
 * extension docs list no helper for them, so they are the panel's contracts,
 * resolved from the container. If one of them changes, this class is the only
 * thing to adapt.
 *
 * The extension reimplements nothing the panel already does: egg change,
 * variables, reinstall, backup and node check all stay the panel's, so a rule
 * that changes there is followed here.
 */
class PanelActions
{
    public function __construct(
        private readonly ChangesServerEgg $eggs,
        private readonly UpdatesServerStartup $startup,
        private readonly UpdatesServerDockerImage $dockerImage,
        private readonly ReinstallsServers $reinstalls,
        private readonly VariableValidatorService $validator,
    ) {
    }

    /** The same lightweight call the admin node screen uses. */
    public function isNodeReachable(Server $server): bool
    {
        try {
            Daemon::node($server->node)->systemInformation();

            return true;
        } catch (DaemonConnectionException) {
            return false;
        }
    }

    /** Same rule as the panel's own Backups tab (and InitiateBackup). */
    public function hasBackupSlot(Server $server): bool
    {
        return $server->backup_limit > 0
            && $server->backups()->nonFailed()->count() < $server->backup_limit;
    }

    /**
     * @throws \Illuminate\Validation\ValidationException
     */
    public function startBackup(Server $server, string $name): Backup
    {
        // InitiatesBackups keeps state between calls: always a fresh instance.
        return app(InitiatesBackups::class)->initiate($server, $name);
    }

    /**
     * Values of the variables a user may edit, validated with the egg's own rules.
     *
     * @param  array<string, mixed>  $environment
     * @return Collection<int, \Pterodactyl\Data\ValidatedEggVariable>
     *
     * @throws \Illuminate\Validation\ValidationException
     */
    public function validateUserVariables(Egg $egg, array $environment): Collection
    {
        return $this->validator->validate($egg, $environment, User::USER_LEVEL_USER);
    }

    /**
     * Moves the server to the egg (egg, startup command and first Docker image
     * of the egg), starting from scratch: the previous egg's variable values are
     * not carried over. No elevation is involved in the variables, they are
     * written afterwards at the user level (applyUserVariables()).
     */
    public function changeEgg(Server $server, Egg $egg, ?string $dockerImage): Server
    {
        $server = $this->eggs->change($server, $egg, false);

        if ($dockerImage !== null && $dockerImage !== $server->image) {
            $server = $this->dockerImage->update($server, $dockerImage);
        }

        return $server;
    }

    /**
     * Written with the panel's own user-level filter, on the state of the
     * variables at that moment (an admin may have locked one in the meantime).
     *
     * @param  array<string, mixed>  $environment
     */
    public function applyUserVariables(Server $server, array $environment): Server
    {
        return $this->startup->update($server, ['environment' => $environment], User::USER_LEVEL_USER);
    }

    public function reinstall(Server $server): Server
    {
        return $this->reinstalls->reinstall($server);
    }
}
