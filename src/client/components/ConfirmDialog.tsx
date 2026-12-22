import { useState } from 'react';
import { Alert, Button, Dialog, Input, Label } from '@pterodactyl/sdk';

interface Props {
    serverName: string;
    targetLabel: string;
    withBackup: boolean;
    pending: boolean;
    /** The name that was typed: it is the one sent, so the backend's check is a real one. */
    onConfirm: (typedName: string) => void;
    onClose: () => void;
}

/** Nothing is sent before the exact name of the server is typed; the backend checks it again. */
export default function ConfirmDialog({ serverName, targetLabel, withBackup, pending, onConfirm, onClose }: Props) {
    const [typed, setTyped] = useState('');
    const matches = typed.trim() === serverName.trim();

    return (
        <Dialog open onClose={pending ? () => undefined : onClose} title={`Switch to ${targetLabel}?`} description={'Every file on this server will be deleted.'}>
            <div className={'es:grid es:gap-3'}>
                <Alert type={'danger'}>
                    The server is reinstalled with {targetLabel}: all its files are deleted, with no exception. Once the deletion has begun, it cannot be undone.
                    {withBackup ? ' A safety backup is made first.' : ' No backup is made.'}
                </Alert>
                <div className={'es:grid es:gap-1'}>
                    <Label htmlFor={'es-confirm-name'}>
                        Type the server name <strong>{serverName}</strong> to confirm
                    </Label>
                    <Input id={'es-confirm-name'} autoComplete={'off'} value={typed} onChange={(event) => setTyped(event.target.value)} />
                </div>
                <Dialog.Footer>
                    <Button isSecondary disabled={pending} onClick={onClose}>
                        Keep the current game
                    </Button>
                    <Button color={'red'} disabled={!matches} isLoading={pending} onClick={() => matches && onConfirm(typed.trim())}>
                        Switch game
                    </Button>
                </Dialog.Footer>
            </div>
        </Dialog>
    );
}
