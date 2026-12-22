<?php

namespace EggSwitch\Services;

use Illuminate\Auth\Access\AuthorizationException;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;

/**
 * The heart of the extension's authorization: a single method, called at the
 * very start of EVERY action that touches a specific server (reads included).
 *
 * The panel's route stack only says "this user may see this server" (404
 * otherwise) and refuses a suspended or busy one; it authorizes nothing about
 * switching the egg, which wipes the whole server, an action heavier than any
 * a subuser can do natively. It is therefore reserved for the OWNER and the
 * root administrators, with no permission to hand out. Opening it to
 * subusers someday means a dedicated permission, checked here and nowhere else.
 *
 * The check is always made on the server as loaded from the database, never
 * on an id taken from the payload.
 */
class EggSwitchScopeService
{
    public function canSwitch(User $user, Server $server): bool
    {
        return (int) $server->owner_id === (int) $user->id || $user->root_admin;
    }

    /**
     * @throws AuthorizationException
     */
    public function assertCanSwitch(User $user, Server $server): void
    {
        if (! $this->canSwitch($user, $server)) {
            throw new AuthorizationException('Only the owner of this server can switch its game.');
        }
    }
}
