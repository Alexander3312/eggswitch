import { useQuery } from '@tanstack/react-query';
import { Alert, PanelLink, useCurrentServerRequired, useCurrentUser } from '@pterodactyl/sdk';
import { isConflict, statusQueryOptions, useServerRefresh } from '../api';
import { getConfig } from '../config';
import { STATUS_LABELS } from './ProgressPanel';
import { ACTIVE_STATUSES } from '../types';
import { canSwitch, canUseSwitchTab } from '../visibility';

/**
 * Above the console while a game switch runs. A failure here must never break the
 * console itself: the request is read quietly and nothing is shown on any error. Only the
 * people who can switch the game call the extension (everyone else would get a 403).
 */
export default function ConsoleBanner() {
    const server = useCurrentServerRequired();
    const user = useCurrentUser();
    const identifier = server.attributes.identifier;
    const allowed = canSwitch({ user, server });
    const installing = server.attributes.status === 'installing' || server.attributes.is_installing;

    // The screen's own query (same key, same polling): one shared request, one shared cache.
    // Looked at when the console is shown and when the tab regains focus; no loop at rest.
    // Only a request that was seen running is followed until it ends.
    const status = useQuery({
        ...statusQueryOptions(identifier),
        // Nothing to look at while no game is offered (and nobody can start a switch).
        enabled: allowed && !installing && getConfig().hasSelfService !== false,
        // Read again when the user comes back to the browser tab (no cost at rest), so a
        // switch started elsewhere shows up without reloading the page.
        refetchOnWindowFocus: true,
    });

    // While the server installs, the panel refuses the call: the last known request stays, but
    // an install means the switch is past the backup, so it is shown as the reinstall.
    const request = status.data;
    const active = allowed && request !== undefined && request !== null && ACTIVE_STATUSES.includes(request.status);

    // While a running request is shown, the server is read again now and then: the socket may miss
    // the start of the install (the status then answers 409, and keeps doing so every poll) or its end.
    useServerRefresh(server.attributes.uuid, active && (installing || (status.isError && isConflict(status.error))));

    if (!active) return null;
    const shown = installing ? 'wiping' : request.status;

    // Currently redundant: the banner is disabled in the same cases (no self-service egg, or no right
    // to switch). Kept so the link never points to a tab its reader cannot open.
    const link = canUseSwitchTab({ user, server, config: getConfig() });

    return (
        <Alert type={'warning'} className={'es:mb-4'}>
            {STATUS_LABELS[shown] ?? 'A game switch is in progress for this server.'}{' '}
            {link && (
                <PanelLink destination={{ extension: 'eggswitch', screen: 'switch', params: { id: identifier } }} className={'es:font-bold es:underline'}>
                    View details
                </PanelLink>
            )}
        </Alert>
    );
}
