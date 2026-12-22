import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    ServerContentBlock,
    SocketEvent,
    Spinner,
    Switch,
    TitledGreyBox,
    httpErrorToHuman,
    invalidateServerData,
    toast,
    useCurrentServerRequired,
    useCurrentUser,
    useExtensionAction,
    useServerWebsocketEvent,
} from '@pterodactyl/sdk';
import { cancelRequest, getEggs, isConflict, queryKeys, requestReinstall, statusQueryOptions, useServerRefresh } from '../api';
import ConfirmDialog from '../components/ConfirmDialog';
import EggPicker from '../components/EggPicker';
import ProgressPanel from '../components/ProgressPanel';
import VariablesForm from '../components/VariablesForm';
import { canSwitch } from '../visibility';
import { ACTIVE_STATUSES, type EggEntry } from '../types';

export default function SwitchScreen() {
    const server = useCurrentServerRequired();
    const user = useCurrentUser();
    const allowed = canSwitch({ user, server });

    return (
        <ServerContentBlock title={'Switch game'}>
            <TitledGreyBox title={'Change the game of this server'}>
                {allowed ? <Switcher /> : <Alert type={'warning'}>Only the owner of this server can switch its game.</Alert>}
            </TitledGreyBox>
        </ServerContentBlock>
    );
}

function Switcher() {
    const server = useCurrentServerRequired();
    const queryClient = useQueryClient();
    const identifier = server.attributes.identifier;
    const uuid = server.attributes.uuid;

    // Read on the server itself: the panel refuses every call of the extension (409) while
    // the server is installing, which is exactly when a switch is running.
    const installing = server.attributes.status === 'installing' || server.attributes.is_installing;

    // Shared with the console banner (same key, same polling), and read again on every mount.
    const status = useQuery({ ...statusQueryOptions(identifier), enabled: !installing });

    const request = status.data ?? null;
    const active = request !== null && ACTIVE_STATUSES.includes(request.status);
    // A 409 answers for the server's state (installing, suspended, in maintenance), not for the request.
    const blocked = installing || (status.isError && isConflict(status.error));

    const [dismissed, setDismissed] = useState<number | null>(null);
    const [cancelling, setCancelling] = useState(false);

    // The end of the reinstall: read the request and the server again right away.
    useServerWebsocketEvent(SocketEvent.INSTALL_COMPLETED, async () => {
        // Each on its own: a server that cannot be read must not stop the request from being read.
        await Promise.allSettled([invalidateServerData(uuid, ['server']), queryClient.invalidateQueries({ queryKey: queryKeys.all(identifier) })]);
    });

    // If the socket is down when the install ends, the server is still read again now and then.
    // The same when the install started unseen: a running request answered by a 409 is most
    // likely installing, and once the server says so, the status stops being polled.
    useServerRefresh(uuid, installing || (blocked && active));

    const cancel = useExtensionAction('cancel', async () => {
        setCancelling(true);
        try {
            // The backend either cancels the request or refuses it (404/409), which lands in the catch below.
            await cancelRequest(identifier);
            queryClient.setQueryData(queryKeys.status(identifier), null);
            toast.success('The game switch was cancelled.');
        } catch (error) {
            toast.error(httpErrorToHuman(error));
        } finally {
            setCancelling(false);
            await queryClient.invalidateQueries({ queryKey: queryKeys.status(identifier) }).catch(() => undefined);
        }
    });

    if (installing || active) {
        // Once the server installs, the request is past its point of no return: the cached status
        // (read before the install, and frozen since) may still say "backup" and offer a Cancel.
        return <ProgressPanel status={!active ? null : installing ? 'wiping' : request.status} cancelling={cancelling} onCancel={cancel} />;
    }

    // The panel also answers 409 for a suspended server or a node under maintenance: nothing is running then.
    if (blocked) {
        return <Alert type={'warning'}>This server cannot be switched right now: it is suspended, its node is under maintenance, or another operation is running on it.</Alert>;
    }

    if (status.isLoading) return <Spinner centered />;
    // Only when nothing was ever read: with a status already known, a failed read again keeps the screen.
    if (status.isError && status.data === undefined) {
        return (
            <Alert type={'danger'}>
                {httpErrorToHuman(status.error)}{' '}
                <Button isSecondary size={'small'} onClick={() => void status.refetch()}>
                    Try again
                </Button>
            </Alert>
        );
    }

    return (
        <div className={'es:grid es:gap-4'}>
            {request?.status === 'done' && request.id !== dismissed && (
                <Alert type={'success'}>
                    The game switch is complete.{' '}
                    <button type={'button'} className={'es:underline'} onClick={() => setDismissed(request.id)}>
                        Dismiss
                    </button>
                </Alert>
            )}
            {request?.status === 'failed' && request.id !== dismissed && (
                <Alert type={'danger'}>
                    The last game switch failed{request.failed_reason ? `: ${request.failed_reason}` : '.'}{' '}
                    <button type={'button'} className={'es:underline'} onClick={() => setDismissed(request.id)}>
                        Dismiss
                    </button>
                </Alert>
            )}
            <Form />
        </div>
    );
}

function Form() {
    const server = useCurrentServerRequired();
    const queryClient = useQueryClient();
    const identifier = server.attributes.identifier;

    // The backup slots, the node's state and the current egg are live: never shown from an old cache.
    const eggs = useQuery({ queryKey: queryKeys.eggs(identifier), queryFn: () => getEggs(identifier), retry: false, refetchOnMount: 'always' });

    const [selectedId, setSelectedId] = useState<number | null>(null);
    // Values typed by the user, per egg: switching eggs back and forth keeps them.
    const [typed, setTyped] = useState<Record<number, Record<string, string>>>({});
    const [withBackup, setWithBackup] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [pending, setPending] = useState(false);

    const selected: EggEntry | null = useMemo(
        () => eggs.data?.data.flatMap((group) => group.eggs).find((egg) => egg.id === selectedId) ?? null,
        [eggs.data, selectedId]
    );

    const values = useMemo(() => {
        if (!selected) return {};

        return Object.fromEntries(selected.variables.map((variable) => [variable.env_variable, typed[selected.id]?.[variable.env_variable] ?? variable.default_value ?? '']));
    }, [selected, typed]);

    // One request at a time: a second click before the next render must not send a second one.
    const inFlight = useRef(false);

    const submit = useExtensionAction('reinstall', async (typedName: string) => {
        if (!selected || inFlight.current) return;
        inFlight.current = true;

        // The backup is decided from the slots as they are NOW, not from what was ticked earlier.
        const live = eggs.data?.server;
        const backup = withBackup && live !== undefined && live.backup_limit > 0 && live.backup_used < live.backup_limit;

        setPending(true);
        try {
            const result = await requestReinstall(identifier, {
                eggId: selected.id,
                confirmServerName: typedName,
                withBackup: backup,
                environment: values,
            });
            queryClient.setQueryData(queryKeys.status(identifier), result);
            if (result.status === 'failed') {
                toast.error(result.failed_reason ?? 'The game switch could not start.');
            } else {
                toast.success('The game switch has started.');
            }
            setConfirming(false);
            // The server is about to be installing: read it now rather than at the next poll.
            void invalidateServerData(server.attributes.uuid, ['server']).catch(() => undefined);
        } catch (error) {
            toast.error(httpErrorToHuman(error));
            setConfirming(false);
        } finally {
            inFlight.current = false;
            setPending(false);
            await queryClient.invalidateQueries({ queryKey: queryKeys.status(identifier) }).catch(() => undefined);
        }
    });

    if (eggs.isLoading) return <Spinner centered />;
    if (eggs.isError) return <Alert type={'danger'}>{httpErrorToHuman(eggs.error)}</Alert>;
    if (!eggs.data || eggs.data.data.length === 0) {
        return <Alert type={'info'}>No game is available for switching on this panel yet. An administrator has to allow at least one.</Alert>;
    }

    const { backup_limit: limit, backup_used: used, node_reachable: reachable } = eggs.data.server;
    const backupPossible = limit > 0 && used < limit;

    return (
        <div className={'es:grid es:gap-4'}>
            <p className={'es:text-sm es:text-muted-foreground'}>
                Reinstall this server with a different game. <strong className={'es:text-foreground'}>All current server files will be deleted.</strong> Turn on the safety backup below if you want to keep a copy.
            </p>

            {!reachable && <Alert type={'danger'}>This server's node is currently unreachable: a reinstall would almost certainly fail. Try again later.</Alert>}

            <EggPicker groups={eggs.data.data} currentEggId={eggs.data.current_egg_id} selectedId={selectedId} onSelect={setSelectedId} />

            {selected && (
                <div className={'es:grid es:gap-4'}>
                    <VariablesForm
                        variables={selected.variables}
                        values={values}
                        onChange={(envVariable, value) => setTyped((current) => ({ ...current, [selected.id]: { ...current[selected.id], [envVariable]: value } }))}
                    />

                    {/* The help text is the Switch's description: the SDK links it with aria-describedby. */}
                    <Switch
                        label={'Make a safety backup first'}
                        description={
                            backupPossible
                                ? `Backups used: ${used} of ${limit}.`
                                : limit > 0
                                  ? `No backup slot is free (${used} of ${limit} used): delete one to make a safety backup.`
                                  : 'This server cannot make backups.'
                        }
                        checked={withBackup && backupPossible}
                        disabled={!backupPossible}
                        onChange={setWithBackup}
                    />

                    <Alert type={'warning'}>All the files of the server will be deleted and the game reinstalled from scratch. This cannot be undone once it has begun.</Alert>

                    <div>
                        <Button color={'red'} disabled={!reachable} onClick={() => setConfirming(true)}>
                            Switch to {selected.label}
                        </Button>
                    </div>
                </div>
            )}

            {confirming && selected && (
                <ConfirmDialog
                    serverName={server.attributes.name}
                    targetLabel={selected.label}
                    withBackup={withBackup && backupPossible}
                    pending={pending}
                    onConfirm={(typedName) => submit(typedName)}
                    onClose={() => setConfirming(false)}
                />
            )}
        </div>
    );
}
