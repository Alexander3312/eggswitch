<?php

namespace EggSwitch\Support;

use EggSwitch\Models\AllowedEgg;
use Illuminate\Database\Eloquent\Builder;
use Pterodactyl\Models\Egg;

/**
 * Whitelists of the eggs eligible for a switch, stored in the database
 * (`ext_eggswitch_allowed_eggs`, AllowedEgg model) and edited from the admin
 * screen: changing the list needs neither a redeploy nor writing a PHP file.
 *
 * This class is the only facade used by the rest of the code and by other
 * extensions (a modpack installer asks it whether an install is possible);
 * nobody else knows the Eloquent model. The two lists are INDEPENDENT: an egg
 * can be in one, the other, both, or neither.
 *
 * - `all()`/`isAllowed()`: classic self-service, exposed in the "Switch game"
 *   tab. The user picks the egg and fills in the variables.
 * - `isAllowedForAddon()`: reserved for a direct call from
 *   ANOTHER extension (`EggSwitchRequestService::requestReinstallForAddon()`),
 *   never exposed by an HTTP route.
 */
class EggWhitelist
{
    /**
     * @return array<int, array{label: string, description: string}> by egg id
     */
    public static function all(): array
    {
        return self::mapRows(AllowedEgg::query()->where('self_service', true));
    }

    public static function isAllowed(int $eggId): bool
    {
        return AllowedEgg::query()->where('egg_id', $eggId)->where('self_service', true)->exists();
    }

    /**
     * Whether the Switch game tab has anything to offer. An entry whose egg was deleted from
     * the panel offers nothing (it only stays in the list so it can be removed).
     */
    public static function hasSelfService(): bool
    {
        return AllowedEgg::query()->where('self_service', true)->whereIn('egg_id', Egg::query()->select('id'))->exists();
    }

    public static function isAllowedForAddon(int $eggId): bool
    {
        return AllowedEgg::query()->where('egg_id', $eggId)->where('for_addon', true)->exists();
    }

    /**
     * @param  Builder<AllowedEgg>  $query
     * @return array<int, array{label: string, description: string}>
     */
    private static function mapRows(Builder $query): array
    {
        return $query->orderBy('egg_id')->get()
            ->mapWithKeys(fn (AllowedEgg $egg) => [
                $egg->egg_id => ['label' => $egg->label, 'description' => $egg->description ?? ''],
            ])
            ->all();
    }
}
