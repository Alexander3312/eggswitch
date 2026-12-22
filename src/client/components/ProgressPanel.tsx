import { Alert, Button, Spinner } from '@pterodactyl/sdk';
import { CANCELLABLE_STATUSES, type RequestStatus } from '../types';

export const STATUS_LABELS: Record<string, string> = {
    waiting_backup: 'Safety backup in progress before the game switch.',
    ready_to_wipe: 'The game switch will start shortly.',
    wiping: 'Reinstall in progress: the server is starting from scratch with the new game.',
};

interface Props {
    /** The request's status, or null when only the server's own installing state is known. */
    status: RequestStatus | null;
    cancelling: boolean;
    onCancel: () => void;
}

/** A request is running: what it is doing, and the way out while the wipe has not begun. */
export default function ProgressPanel({ status, cancelling, onCancel }: Props) {
    const label = (status && STATUS_LABELS[status]) || 'The server is being reinstalled.';
    const cancellable = status !== null && CANCELLABLE_STATUSES.includes(status);

    // No live region on the wrapper: the SDK Alert is already one (role="alert") and announces the label.
    return (
        <div className={'es:grid es:gap-3'}>
            <Alert type={'warning'}>
                <span className={'es:inline-flex es:items-center es:gap-2'}>
                    <Spinner size={'small'} />
                    {label}
                </span>
            </Alert>
            {cancellable ? (
                <div>
                    <Button isSecondary color={'red'} isLoading={cancelling} onClick={onCancel}>
                        Cancel the switch
                    </Button>
                    <p className={'es:mt-2 es:text-sm es:text-muted-foreground'}>It can be cancelled until the server's files start being deleted.</p>
                </div>
            ) : (
                <p className={'es:text-sm es:text-muted-foreground'}>The files are being replaced: this can no longer be cancelled.</p>
            )}
        </div>
    );
}
