import { useState } from 'react';
import { Alert, Button, Dialog, Input, Label, Select, Switch } from '@pterodactyl/sdk';
import type { AllowedEntry, PanelEgg } from '../types';

export interface AllowedEggForm {
    eggId: number;
    label: string;
    description: string;
    selfService: boolean;
    forAddon: boolean;
}

interface Props {
    /** The entry being edited; null to add one. */
    entry: AllowedEntry | null;
    /** The eggs that can still be added (those already listed are edited instead). */
    available: PanelEgg[];
    pending: boolean;
    onSave: (form: AllowedEggForm) => void;
    onClose: () => void;
}

const eggLabel = (egg: PanelEgg) => (egg.tags.length > 0 ? `${egg.name} (${egg.tags.join(', ')})` : egg.name);

/** Add an egg to the list, or edit its entry. The egg is picked, never typed: ids differ between panels. */
export default function AllowedEggDialog({ entry, available, pending, onSave, onClose }: Props) {
    const editing = entry !== null;
    const [eggId, setEggId] = useState<number | null>(entry?.egg_id ?? null);
    const [label, setLabel] = useState(entry?.label ?? '');
    const [description, setDescription] = useState(entry?.description ?? '');
    const [selfService, setSelfService] = useState(entry?.self_service ?? true);
    const [forAddon, setForAddon] = useState(entry?.for_addon ?? false);

    // The egg may disappear from the choices while the dialog is open (someone else added it).
    const chosenEggId = editing || available.some((egg) => egg.id === eggId) ? eggId : null;

    const choose = (value: string | number) => {
        const egg = available.find((candidate) => candidate.id === Number(value));
        if (!egg) return;

        const previous = available.find((candidate) => candidate.id === eggId);
        const oneLine = (text: string | null) => (text ?? '').replace(/\s*\n\s*/g, ' ').slice(0, 5000);

        // The egg's own name and description are the starting point, but what the admin typed is kept:
        // they are only replaced while still empty or still the previous egg's own text.
        if (label === '' || label === previous?.name) setLabel(egg.name);
        if (description === '' || description === oneLine(previous?.description ?? null)) setDescription(oneLine(egg.description));
        setEggId(egg.id);
    };

    const valid = chosenEggId !== null && label.trim() !== '';

    return (
        <Dialog
            open
            onClose={pending ? () => undefined : onClose}
            title={editing ? 'Edit an allowed egg' : 'Allow an egg'}
            description={'Choose the game, how it is shown to the owners, and where it is offered.'}
        >
            <div className={'es:grid es:gap-3'}>
                <div className={'es:grid es:gap-1'}>
                    <Label htmlFor={'es-admin-egg'}>Egg</Label>
                    {editing ? (
                        <Input id={'es-admin-egg'} disabled value={entry.egg_name ?? `Egg #${entry.egg_id} (deleted)`} readOnly />
                    ) : (
                        <Select
                            id={'es-admin-egg'}
                            value={chosenEggId === null ? '' : String(chosenEggId)}
                            placeholder={'Choose an egg'}
                            options={available.map((egg) => ({ value: String(egg.id), label: eggLabel(egg) }))}
                            onChange={choose}
                        />
                    )}
                    {!editing && available.length === 0 && <p className={'es:text-xs es:text-muted-foreground'}>Every egg of the panel is already in the list.</p>}
                </div>

                <div className={'es:grid es:gap-1'}>
                    <Label htmlFor={'es-admin-label'}>Display name</Label>
                    <Input id={'es-admin-label'} maxLength={255} value={label} onChange={(event) => setLabel(event.target.value)} />
                </div>

                <div className={'es:grid es:gap-1'}>
                    <Label htmlFor={'es-admin-description'}>Description</Label>
                    <Input id={'es-admin-description'} maxLength={5000} value={description} onChange={(event) => setDescription(event.target.value)} />
                </div>

                <div className={'es:grid es:gap-2'}>
                    <Switch label={'Self-service'} description={'Offered in the Switch game tab.'} checked={selfService} onChange={setSelfService} />
                    <Switch label={'For other extensions'} description={'Usable by an extension such as Addon Browser.'} checked={forAddon} onChange={setForAddon} />
                    {!selfService && !forAddon && <Alert type={'info'}>With both off, the egg stays in the list but is offered nowhere.</Alert>}
                </div>

                <Dialog.Footer>
                    <Button isSecondary disabled={pending} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        disabled={!valid}
                        isLoading={pending}
                        onClick={() => chosenEggId !== null && onSave({ eggId: chosenEggId, label: label.trim(), description: description.trim(), selfService, forAddon })}
                    >
                        {editing ? 'Save' : 'Allow this egg'}
                    </Button>
                </Dialog.Footer>
            </div>
        </Dialog>
    );
}
