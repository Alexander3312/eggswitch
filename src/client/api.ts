import { useEffect } from 'react';
import { queryOptions } from '@tanstack/react-query';
import { http, invalidateServerData } from '@pterodactyl/sdk';
import { ACTIVE_STATUSES, type AllowedEggInput, type AllowedEggsResponse, type AllowedEntry, type EggsResponse, type ReinstallInput, type SwitchRequest } from './types';

const serverUrl = (server: string, path: string) => `/api/client/servers/${server}/extensions/eggswitch/${path}`;

export const queryKeys = {
    all: (server: string) => ['eggswitch', server] as const,
    eggs: (server: string) => ['eggswitch', server, 'eggs'] as const,
    status: (server: string) => ['eggswitch', server, 'status'] as const,
};

export async function getEggs(server: string): Promise<EggsResponse> {
    const { data } = await http.get<EggsResponse>(serverUrl(server, 'eggs'));

    return data;
}

/** The active request, or the one that ended less than 15 minutes ago (done or failed). */
export async function getStatus(server: string): Promise<SwitchRequest | null> {
    const { data } = await http.get<{ data: SwitchRequest | null }>(serverUrl(server, 'status'));

    return data.data;
}

/** While a request runs, its status is read again this often. */
export const STATUS_POLL_MS = 5_000;

/** While a switch is believed to be reinstalling the server, the server is read again this often. */
export const SERVER_REFRESH_MS = 15_000;

/**
 * Reads the server again every SERVER_REFRESH_MS while `enabled`: a fallback for a socket
 * event that was missed (the start or the end of the install). It only re-reads what the
 * panel already shows; the panel's own InstallListener sets `status` from the socket.
 */
export function useServerRefresh(uuid: string, enabled: boolean): void {
    useEffect(() => {
        if (!enabled) return;
        const timer = setInterval(() => void invalidateServerData(uuid, ['server']).catch(() => undefined), SERVER_REFRESH_MS);

        return () => clearInterval(timer);
    }, [enabled, uuid]);
}

/**
 * The one definition of the status query, shared by the screen and the console banner: same
 * key, same polling. Every place that shows the request reads the same cache entry, and
 * TanStack runs a single request per tick however many of them are mounted.
 *
 * The app's default staleTime (30 s) would show a request state that may be outdated when the
 * screen or the console opens: the status is read again on every mount.
 */
export function statusQueryOptions(server: string) {
    return queryOptions({
        queryKey: queryKeys.status(server),
        queryFn: () => getStatus(server),
        retry: false,
        refetchOnMount: 'always',
        // Only a request that was seen running is followed until it ends: no loop at rest.
        refetchInterval: (query) => {
            const current = query.state.data;

            return current && ACTIVE_STATUSES.includes(current.status) ? STATUS_POLL_MS : false;
        },
    });
}

export async function requestReinstall(server: string, input: ReinstallInput): Promise<SwitchRequest> {
    const { data } = await http.post<{ data: SwitchRequest }>(serverUrl(server, 'reinstall'), {
        egg_id: input.eggId,
        confirm_server_name: input.confirmServerName,
        with_backup: input.withBackup,
        environment: input.environment,
    });

    return data.data;
}

export async function cancelRequest(server: string): Promise<SwitchRequest> {
    const { data } = await http.post<{ data: SwitchRequest }>(serverUrl(server, 'cancel'));

    return data.data;
}

/**
 * The panel answers 409 to every route of the extension while the server is installing
 * (and when it is suspended or its node is in maintenance), root administrators included:
 * during a switch, that is "still running", not a failure.
 */
export function isConflict(error: unknown): boolean {
    return (error as { response?: { status?: number } } | null)?.response?.status === 409;
}

const adminUrl = (path: string) => `/api/admin/extensions/eggswitch/${path}`;

export const adminQueryKey = ['eggswitch', 'admin', 'allowed-eggs'] as const;

export async function getAllowedEggs(): Promise<AllowedEggsResponse> {
    const { data } = await http.get<AllowedEggsResponse>(adminUrl('allowed-eggs'));

    return data;
}

/** Adds the egg to the list, or replaces its entry when it is already there. */
export async function createAllowedEgg(eggId: number, input: AllowedEggInput): Promise<AllowedEntry> {
    const { data } = await http.post<{ data: AllowedEntry }>(adminUrl('allowed-eggs'), { egg_id: eggId, ...input });

    return data.data;
}

export async function updateAllowedEgg(id: number, input: AllowedEggInput): Promise<AllowedEntry> {
    const { data } = await http.put<{ data: AllowedEntry }>(adminUrl(`allowed-eggs/${id}`), input);

    return data.data;
}

export async function deleteAllowedEgg(id: number): Promise<void> {
    await http.delete(adminUrl(`allowed-eggs/${id}`));
}
