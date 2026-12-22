import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Badge,
    Button,
    DeleteAction,
    Dialog,
    EditAction,
    Input,
    Label,
    PageContentBlock,
    RowActions,
    Select,
    Spinner,
    Table,
    TitledGreyBox,
    actionsColumn,
    httpErrorToHuman,
    toast,
    useExtensionAction,
} from '@pterodactyl/sdk';
import { adminQueryKey, createAllowedEgg, deleteAllowedEgg, getAllowedEggs, updateAllowedEgg } from '../api';
import AllowedEggDialog, { type AllowedEggForm } from '../components/AllowedEggDialog';
import type { AllowedEntry } from '../types';

const PER_PAGE = 10;

type ListFilter = 'all' | 'self_service' | 'for_addon' | 'none' | 'deleted';

const FILTERS: { value: ListFilter; label: string }[] = [
    { value: 'all', label: 'All entries' },
    { value: 'self_service', label: 'Offered in the tab' },
    { value: 'for_addon', label: 'For other extensions' },
    { value: 'none', label: 'Offered nowhere' },
    { value: 'deleted', label: 'Egg deleted from the panel' },
];

type SortKey = 'egg_id' | 'egg_name' | 'label';

const SORTS: { value: SortKey; label: string }[] = [
    { value: 'egg_id', label: 'Egg ID' },
    { value: 'egg_name', label: 'Egg' },
    { value: 'label', label: 'Display name' },
];

const sortText = (entry: AllowedEntry, key: SortKey): string | number => (key === 'egg_id' ? entry.egg_id : key === 'egg_name' ? (entry.egg_name ?? '').toLowerCase() : entry.label.toLowerCase());

const matchesFilter = (entry: AllowedEntry, filter: ListFilter) => {
    switch (filter) {
        case 'self_service':
            return entry.self_service;
        case 'for_addon':
            return entry.for_addon;
        case 'none':
            return !entry.self_service && !entry.for_addon;
        case 'deleted':
            return entry.egg_name === null;
        default:
            return true;
    }
};

const truncate = (text: string | null, length = 80) => (text && text.length > length ? `${text.slice(0, length)}…` : (text ?? ''));

export default function AllowedEggsScreen() {
    const queryClient = useQueryClient();
    const list = useQuery({ queryKey: adminQueryKey, queryFn: getAllowedEggs, retry: false });

    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<ListFilter>('all');
    const [sortKey, setSortKey] = useState<SortKey>('egg_id');
    const [descending, setDescending] = useState(false);
    const [page, setPage] = useState(1);
    const [editing, setEditing] = useState<AllowedEntry | 'new' | null>(null);
    const [deleting, setDeleting] = useState<AllowedEntry | null>(null);
    const [pending, setPending] = useState(false);
    const inFlight = useRef(false);

    const entries = useMemo(() => list.data?.entries ?? [], [list.data]);

    const visible = useMemo(() => {
        const needle = search.trim().toLowerCase();

        const matching = entries.filter(
            (entry) =>
                matchesFilter(entry, filter) &&
                (needle === '' || [entry.label, entry.egg_name ?? '', entry.description ?? '', ...entry.tags].some((text) => text.toLowerCase().includes(needle)))
        );

        // Sorted here, over the whole list, BEFORE the pages are cut: the table would only sort the page it is given.
        return [...matching].sort((a, b) => {
            const left = sortText(a, sortKey);
            const right = sortText(b, sortKey);
            const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));

            return (descending ? -order : order) || a.id - b.id;
        });
    }, [entries, search, filter, sortKey, descending]);

    const pages = Math.max(1, Math.ceil(visible.length / PER_PAGE));
    const current = Math.min(page, pages);
    const rows = visible.slice((current - 1) * PER_PAGE, current * PER_PAGE);

    const available = useMemo(() => {
        const listed = new Set(entries.map((entry) => entry.egg_id));

        return (list.data?.eggs ?? []).filter((egg) => !listed.has(egg.id));
    }, [entries, list.data]);

    // One change at a time, and the list is read again afterwards whatever happened.
    const run = async (work: () => Promise<void>) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setPending(true);
        try {
            await work();
        } catch (error) {
            toast.error(httpErrorToHuman(error));
        } finally {
            inFlight.current = false;
            setPending(false);
            await queryClient.invalidateQueries({ queryKey: adminQueryKey }).catch(() => undefined);
        }
    };

    const save = useExtensionAction('save-allowed-egg', (form: AllowedEggForm) =>
        run(async () => {
            const input = { label: form.label, description: form.description === '' ? null : form.description, self_service: form.selfService, for_addon: form.forAddon };
            if (editing !== null && editing !== 'new') {
                await updateAllowedEgg(editing.id, input);
            } else {
                await createAllowedEgg(form.eggId, input);
            }
            toast.success(`"${form.label}" saved.`);
            setEditing(null);
        })
    );

    const remove = useExtensionAction('delete-allowed-egg', (entry: AllowedEntry) =>
        run(async () => {
            await deleteAllowedEgg(entry.id);
            toast.success(`"${entry.label}" removed from the list.`);
            setDeleting(null);
        })
    );

    let body;
    if (list.isLoading) {
        body = <Spinner centered />;
    } else if (list.isError && !list.data) {
        body = <Alert type={'danger'}>{httpErrorToHuman(list.error)}</Alert>;
    } else {
        body = (
            <div className={'es:grid es:gap-4'}>
                {!entries.some((entry) => entry.self_service && entry.egg_name !== null) && (
                    <Alert type={'warning'}>No game is offered for self-service, so the Switch game tab stays hidden on every server.</Alert>
                )}

                <div className={'es:grid es:gap-2 es:rounded-md es:border es:border-border es:p-3'}>
                    <p className={'es:text-xs es:font-medium es:uppercase es:tracking-wide es:text-muted-foreground'}>Filter and sort the list below</p>
                    <div className={'es:flex es:flex-wrap es:items-center es:gap-3'}>
                        <Input
                            type={'search'}
                            aria-label={'Search'}
                            placeholder={'Search by name, label, description or tag…'}
                            value={search}
                            onChange={(event) => {
                                setSearch(event.target.value);
                                setPage(1);
                            }}
                            className={'es:max-w-sm'}
                        />
                        <div className={'es:flex es:items-center es:gap-2'}>
                            <Label htmlFor={'es-admin-filter'}>Show</Label>
                            <div className={'es:w-56'}>
                                <Select
                                    id={'es-admin-filter'}
                                    value={filter}
                                    options={FILTERS}
                                    onChange={(value) => {
                                        setFilter(String(value) as ListFilter);
                                        setPage(1);
                                    }}
                                />
                            </div>
                        </div>
                        <div className={'es:flex es:items-center es:gap-2'}>
                            <Label htmlFor={'es-admin-sort'}>Sort by</Label>
                            <div className={'es:w-40'}>
                                <Select id={'es-admin-sort'} value={sortKey} options={SORTS} onChange={(value) => setSortKey(String(value) as SortKey)} />
                            </div>
                            <Button isSecondary size={'small'} aria-label={'Descending order'} aria-pressed={descending} onClick={() => setDescending((current) => !current)}>
                                {descending ? '↓' : '↑'}
                            </Button>
                        </div>
                    </div>
                </div>

                {/* The SDK's actions header holds an absolute `sr-only` label that escapes the table's own
                    horizontal scroller: on a narrow screen it would widen the whole page. Positioned and
                    clipped here so it stays inside. */}
                <div className={'es:relative es:overflow-hidden'}>
                    <Table<AllowedEntry>
                        rows={rows}
                        keyOf={(entry) => String(entry.id)}
                        emptyState={entries.length === 0 ? 'No egg is allowed yet.' : 'No entry matches the search and the filter.'}
                        pagination={{ page: current, perPage: PER_PAGE, total: visible.length, count: rows.length, itemLabel: 'eggs', onPageSelect: setPage }}
                        columns={[
                            { id: 'egg', label: 'Egg ID', cell: (entry) => entry.egg_id },
                            {
                                id: 'name',
                                label: 'Egg',
                                cell: (entry) =>
                                    entry.egg_name ?? (
                                        <Badge tone={'danger'} variant={'soft'} size={'sm'}>
                                            egg deleted
                                        </Badge>
                                    ),
                            },
                            { id: 'tags', label: 'Tags', cell: (entry) => entry.tags.join(', ') },
                            { id: 'label', label: 'Display name', cell: (entry) => entry.label },
                            { id: 'description', label: 'Description', cell: (entry) => <span title={entry.description ?? undefined}>{truncate(entry.description)}</span> },
                            {
                                id: 'lists',
                                label: 'Offered',
                                cell: (entry) => (
                                    <span className={'es:flex es:flex-wrap es:gap-1'}>
                                        {entry.self_service && (
                                            <Badge tone={'success'} variant={'soft'} size={'sm'}>
                                                Self-service
                                            </Badge>
                                        )}
                                        {entry.for_addon && (
                                            <Badge tone={'info'} variant={'soft'} size={'sm'}>
                                                Other extensions
                                            </Badge>
                                        )}
                                        {!entry.self_service && !entry.for_addon && (
                                            <Badge tone={'neutral'} variant={'soft'} size={'sm'}>
                                                Not offered
                                            </Badge>
                                        )}
                                    </span>
                                ),
                            },
                            actionsColumn(2, (entry) => (
                                <RowActions>
                                    <EditAction aria-label={`Edit ${entry.label}`} onClick={() => setEditing(entry)} />
                                    <DeleteAction aria-label={`Remove ${entry.label}`} onClick={() => setDeleting(entry)} />
                                </RowActions>
                            )),
                        ]}
                    />
                </div>
            </div>
        );
    }

    return (
        <PageContentBlock title={'Egg Switch'}>
            <div className={'es:grid es:gap-6'}>
                <div className={'es:flex es:flex-wrap es:items-start es:justify-between es:gap-4'}>
                    <p className={'es:max-w-3xl es:text-sm es:text-muted-foreground'}>
                        The games a server owner may switch to. <strong>Self-service</strong> eggs are offered in the Switch game tab of every server.{' '}
                        <strong>For other extensions</strong> eggs can only be requested by another extension (for example Addon Browser, for modpacks): they never
                        show in the tab. Removing an egg, or turning off one of its two settings, makes the requests that came through that setting and are still waiting for their safety backup fail. The tab
                        appears or disappears for users the next time they load a page.
                    </p>
                    <Button disabled={!list.data} onClick={() => setEditing('new')}>
                        Allow an egg
                    </Button>
                </div>
                <TitledGreyBox title={`Allowed eggs${list.data ? ` (${entries.length})` : ''}`}>{body}</TitledGreyBox>
            </div>

            {editing !== null && (
                <AllowedEggDialog
                    entry={editing === 'new' ? null : editing}
                    available={available}
                    pending={pending}
                    onSave={(form) => save(form)}
                    onClose={() => setEditing(null)}
                />
            )}

            {deleting !== null && (
                <Dialog open onClose={pending ? () => undefined : () => setDeleting(null)} title={`Remove "${deleting.label}"?`} description={'The egg stays on the panel; it is only no longer offered.'}>
                    <div className={'es:grid es:gap-3'}>
                        <Alert type={'warning'}>Requests of this game that are waiting for their safety backup will fail.</Alert>
                        <Dialog.Footer>
                            <Button isSecondary disabled={pending} onClick={() => setDeleting(null)}>
                                Keep it
                            </Button>
                            <Button color={'red'} isLoading={pending} onClick={() => remove(deleting)}>
                                Remove
                            </Button>
                        </Dialog.Footer>
                    </div>
                </Dialog>
            )}
        </PageContentBlock>
    );
}
