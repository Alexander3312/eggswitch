import type { ExtensionConfig, SdkServer, SdkUser } from '@pterodactyl/sdk';

interface Context {
    user: Pick<SdkUser, 'rootAdmin'>;
    server?: Pick<SdkServer, 'attributes'> | undefined;
    config: ExtensionConfig;
}

/**
 * Switching the game wipes the server: it is reserved for the owner and the root
 * administrators (the backend refuses everyone else with a 403, this only avoids
 * showing them a tab they cannot use).
 */
export function canSwitch({ user, server }: Pick<Context, 'user' | 'server'>): boolean {
    return user.rootAdmin === true || server?.attributes.server_owner === true;
}

/**
 * The Switch game tab: for those who can switch, and only while at least one game is
 * offered. `hasSelfService` is computed by the backend from the whitelist; when the
 * configuration is missing the tab stays visible, and its screen explains.
 */
export function canUseSwitchTab(context: Context): boolean {
    return canSwitch(context) && context.config.hasSelfService !== false;
}
