<?php

namespace EggSwitch;

use EggSwitch\Console\LegacyImportCommand;
use EggSwitch\Console\RecoverStuckCommand;
use EggSwitch\Listeners\HandleServerOperation;
use EggSwitch\Support\EggWhitelist;
use Illuminate\Console\Scheduling\Schedule;
use Pterodactyl\Extensions\ExtensionProvider;
use Pterodactyl\Services\Extensions\ExtensionSettingDefinition;
use Pterodactyl\Services\Extensions\ExtensionSettingsDefinition;

class EggSwitchProvider extends ExtensionProvider
{
    public function boot(): void
    {
        // routes/server.php and routes/admin.php are mounted when they exist.
        $this->registerApiRoutes();

        $this->registerCommands([RecoverStuckCommand::class, LegacyImportCommand::class]);
        $this->registerSchedule(fn (Schedule $schedule) => $schedule
            ->command('eggswitch:recover-stuck')
            ->everyFiveMinutes()
            ->withoutOverlapping());

        // Reacts to the end of a backup and of a reinstall (see Listeners).
        $this->listenToServerOperations(fn ($event) => $this->app->make(HandleServerOperation::class)($event));

        // The settings API has no hidden or read-only field, and a frontend setting
        // always shows in the admin form. The flag is therefore computed from the
        // whitelist every time it is read (normalizeUsing) and the stored value is
        // ignored: nothing to keep in sync, and an edit in the form changes nothing.
        // The frontend uses it to hide the Switch game tab when no egg is available.
        $this->registerSettings(new ExtensionSettingsDefinition($this->settings(), [
            ExtensionSettingDefinition::make('has_self_service', 'has_self_service', false, ['nullable', 'boolean'], 'hasSelfService')
                ->label('Games available for self-service (automatic)')
                ->help('Informational: on when at least one egg is allowed for self-service. Computed from the egg list, so changing it here has no effect. The Switch game tab is hidden while it is off.')
                ->field('toggle')
                ->frontend()
                ->frontendType('boolean')
                ->normalizeUsing(function (mixed $stored): bool {
                    // Settings can be read before this extension's migrations have run.
                    try {
                        return EggWhitelist::hasSelfService();
                    } catch (\Throwable) {
                        return false;
                    }
                }),
        ]));
    }
}
