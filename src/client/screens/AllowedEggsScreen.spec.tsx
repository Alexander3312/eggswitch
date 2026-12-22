import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { http, toast } from '@pterodactyl/sdk';
import { createExtensionTestHost } from '@pterodactyl/sdk/testing';
import AllowedEggsScreen from './AllowedEggsScreen';
import type { AllowedEggsResponse } from '../types';

const URL = '/api/admin/extensions/eggswitch/allowed-eggs';

const PANEL_EGGS = [
    { id: 1, name: 'Paper', description: 'High-performance Spigot fork.', tags: ['Minecraft'] },
    { id: 2, name: 'Garrys Mod', description: null, tags: ['Source Engine'] },
    { id: 3, name: 'Mumble Server', description: 'Voice chat.', tags: [] },
    { id: 4, name: 'Valheim', description: 'Survival.', tags: ['Survival'] },
];

let data: AllowedEggsResponse;
let calls: { method: string; url: string; body?: unknown }[];
let failure: unknown;

const entry = (over: Record<string, unknown>) => ({
    id: 10,
    egg_id: 1,
    label: 'Paper',
    description: 'Fast',
    self_service: true,
    for_addon: false,
    egg_name: 'Paper',
    tags: ['Minecraft'],
    ...over,
});

beforeEach(() => {
    data = { entries: [entry({}), entry({ id: 11, egg_id: 2, label: 'Garry', description: null, for_addon: true, self_service: false, egg_name: 'Garrys Mod', tags: ['Source Engine'] })], eggs: structuredClone(PANEL_EGGS) };
    calls = [];
    failure = null;
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
        calls.push({ method: 'GET', url });

        return { data } as never;
    });
    const write = (method: string) => async (url: string, body?: unknown) => {
        calls.push({ method, url, body });
        if (failure) throw failure;

        return { data: { data: entry({}) } } as never;
    };
    vi.spyOn(http, 'post').mockImplementation(write('POST') as never);
    vi.spyOn(http, 'put').mockImplementation(write('PUT') as never);
    vi.spyOn(http, 'delete').mockImplementation(write('DELETE') as never);
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

const renderScreen = () => {
    const host = createExtensionTestHost({ extensionId: 'eggswitch', prefix: 'es' });

    return { host, ...render(<AllowedEggsScreen />, { wrapper: host.Wrapper }) };
};

/** The SDK Select only renders its options once opened. */
async function openSelect(id: string) {
    await waitFor(() => expect(document.getElementById(id)).toBeTruthy());
    let node = document.getElementById(id)!.parentElement;
    while (node && !node.querySelector('button')) node = node.parentElement;
    fireEvent.click(node!.querySelector('button')!);
}

test('lists the entries with the egg, its tags, the display name and where it is offered', async () => {
    const { host } = renderScreen();

    expect(await screen.findByText('Allowed eggs (2)')).toBeTruthy();
    expect(screen.getByText('Garry')).toBeTruthy();
    expect(screen.getByText('Source Engine')).toBeTruthy();
    expect(screen.getAllByText('Self-service').length).toBeGreaterThan(0);
    expect(screen.getByText('Other extensions')).toBeTruthy();
    host.dispose();
});

test('says that the tab stays hidden while nothing is offered for self-service', async () => {
    data.entries = [entry({ self_service: false, for_addon: true })];
    const { host } = renderScreen();

    expect(await screen.findByText(/tab stays hidden on every server/)).toBeTruthy();
    host.dispose();
});

test('no warning once a game is offered for self-service', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    expect(screen.queryByText(/tab stays hidden/)).toBeNull();
    host.dispose();
});

test('an empty list says so and offers to add an egg', async () => {
    data.entries = [];
    const { host } = renderScreen();

    expect(await screen.findByText('No egg is allowed yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow an egg' })).toBeTruthy();
    host.dispose();
});

test('an entry whose egg was deleted from the panel is flagged and can still be removed', async () => {
    data.entries = [entry({ id: 12, egg_id: 99, label: 'Gone', egg_name: null, tags: [] })];
    const { host } = renderScreen();

    expect(await screen.findByText('egg deleted')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Gone' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'DELETE', url: URL + '/12', body: undefined }));
    host.dispose();
});

test('the search narrows the list on name, label, description and tags', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'source engine' } });
    await waitFor(() => expect(screen.queryByText('Fast')).toBeNull());
    expect(screen.getByText('Garry')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'nothing like this' } });
    expect(await screen.findByText('No entry matches the search and the filter.')).toBeTruthy();
    host.dispose();
});

test('the filter keeps the entries of one list', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    await openSelect('es-admin-filter');
    fireEvent.click(await screen.findByRole('option', { name: 'For other extensions' }));
    await waitFor(() => expect(screen.queryByText('Fast')).toBeNull());
    expect(screen.getByText('Garry')).toBeTruthy();
    host.dispose();
});

test('adding an egg: the choice fills in the name and description, and the exact request is sent', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Allow an egg' }));
    await openSelect('es-admin-egg');
    // Paper and Garrys Mod are already listed: only the third egg can be added.
    expect(screen.queryByRole('option', { name: /Paper/ })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: 'Mumble Server' }));

    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Mumble Server');
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Voice chat.');
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Voice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Allow this egg' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')).toEqual({
        method: 'POST',
        url: URL,
        body: { egg_id: 3, label: 'Voice', description: 'Voice chat.', self_service: true, for_addon: false },
    });
    host.dispose();
});

test('the Allow button stays off until an egg is chosen and a name given', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Allow an egg' }));
    expect((await screen.findByRole('button', { name: 'Allow this egg' }) as HTMLButtonElement).disabled).toBe(true);
    host.dispose();
});

test('editing an entry changes it by its id and keeps its egg', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paper' }));
    expect((await screen.findByLabelText('Egg') as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Paper 1.21' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')).toEqual({
        method: 'PUT',
        url: URL + '/10',
        body: { label: 'Paper 1.21', description: 'Fast', self_service: true, for_addon: false },
    });
    host.dispose();
});

test('with both lists off the dialog says the egg is offered nowhere', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paper' }));
    fireEvent.click(await screen.findByRole('switch', { name: /Self-service/ }));
    expect(await screen.findByText(/offered nowhere/)).toBeTruthy();
    host.dispose();
});

test('removing an entry asks first, then deletes it', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Paper' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/waiting for their safety backup will fail/)).toBeTruthy();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'DELETE', url: URL + '/10', body: undefined }));
    host.dispose();
});

test("a refusal of the server is shown to the administrator and the dialog stays open", async () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    failure = new AxiosError('Request failed', '422', undefined, undefined, {
        status: 422,
        statusText: 'Unprocessable',
        headers: {},
        config: {} as never,
        data: { errors: [{ code: 'ValidationException', status: '422', detail: 'The label field is required.' }] },
    });
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paper' }));
    await screen.findByLabelText('Display name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(String(error.mock.calls[0]?.[0])).toContain('label field is required');
    host.dispose();
});

test('a list that cannot be read shows the error', async () => {
    vi.mocked(http.get).mockRejectedValue(new AxiosError('Forbidden', '403', undefined, undefined, { status: 403, statusText: 'Forbidden', headers: {}, config: {} as never, data: { errors: [{ code: 'AccessDeniedHttpException', status: '403', detail: 'This action is unauthorized.' }] } }));
    const { host } = renderScreen();

    expect(await screen.findByText(/This action is unauthorized/)).toBeTruthy();
    host.dispose();
});

test('sorting covers the whole list, not only the page on screen', async () => {
    data.entries = Array.from({ length: 12 }, (_, index) => entry({ id: 100 + index, egg_id: 100 + index, label: `Label ${String.fromCharCode(97 + index)}`, egg_name: `Egg ${index}`, tags: [] }));
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (12)');
    await openSelect('es-admin-sort');
    fireEvent.click(await screen.findByRole('option', { name: 'Display name' }));
    const direction = screen.getByRole('button', { name: 'Descending order' });
    expect(direction.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(direction);
    expect(direction.getAttribute('aria-pressed')).toBe('true');

    // Descending by label: the first page holds l..c, so "Label l" (the 12th by id) is on it.
    expect(await screen.findByText('Label l')).toBeTruthy();
    expect(screen.queryByText('Label a')).toBeNull();
    host.dispose();
});

test('the filters "offered nowhere" and "egg deleted" each keep their own entries', async () => {
    data.entries = [entry({}), entry({ id: 12, egg_id: 99, label: 'Gone', egg_name: null, tags: [] }), entry({ id: 13, egg_id: 3, label: 'Idle', self_service: false, for_addon: false, egg_name: 'Mumble Server', tags: [] })];
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (3)');
    await openSelect('es-admin-filter');
    fireEvent.click(await screen.findByRole('option', { name: 'Offered nowhere' }));
    await waitFor(() => expect(screen.queryByText('Gone')).toBeNull());
    expect(screen.getByText('Idle')).toBeTruthy();

    await openSelect('es-admin-filter');
    fireEvent.click(await screen.findByRole('option', { name: 'Egg deleted from the panel' }));
    await waitFor(() => expect(screen.queryByText('Idle')).toBeNull());
    expect(screen.getByText('Gone')).toBeTruthy();
    host.dispose();
});

test('picking another egg keeps what the administrator typed and replaces what was still the egg\'s own text', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Allow an egg' }));
    await openSelect('es-admin-egg');
    fireEvent.click(await screen.findByRole('option', { name: 'Mumble Server' }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Voice' } });

    await openSelect('es-admin-egg');
    fireEvent.click(await screen.findByRole('option', { name: /Valheim/ }));
    expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Voice');
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Survival.');
    host.dispose();
});

test('the Allow button turns on once an egg is chosen and a name is there', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Allow an egg' }));
    await openSelect('es-admin-egg');
    fireEvent.click(await screen.findByRole('option', { name: 'Mumble Server' }));
    expect((screen.getByRole('button', { name: 'Allow this egg' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Allow this egg' }) as HTMLButtonElement).disabled).toBe(true);
    host.dispose();
});

test('editing an entry without a description sends no description', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Garry' }));
    await screen.findByLabelText('Display name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect((calls.find((call) => call.method === 'PUT')!.body as { description: unknown }).description).toBeNull();
    host.dispose();
});

test('a double click on Save sends one request, and the dialog closes and the list is read again once it is done', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paper' }));
    await screen.findByLabelText('Display name');
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByLabelText('Display name')).toBeNull());
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    expect(calls.filter((call) => call.method === 'GET').length).toBeGreaterThan(1);
    host.dispose();
});

test('a failed read after the list was shown keeps the table', async () => {
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    vi.mocked(http.get).mockRejectedValue(new Error('network down'));
    await host.queryClient.invalidateQueries({ queryKey: ['eggswitch', 'admin', 'allowed-eggs'] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByText('Garry')).toBeTruthy();
    host.dispose();
});

test('a failed save keeps the dialog open', async () => {
    vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    failure = new Error('boom');
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (2)');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Paper' }));
    await screen.findByLabelText('Display name');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByLabelText('Display name')).toBeTruthy();
    host.dispose();
});

test('an entry whose egg was deleted does not count as a game offered for self-service', async () => {
    data.entries = [entry({ id: 12, egg_id: 99, label: 'Gone', egg_name: null, tags: [] })];
    const { host } = renderScreen();

    expect(await screen.findByText(/tab stays hidden on every server/)).toBeTruthy();
    host.dispose();
});

test('more than ten entries are paged', async () => {
    data.entries = Array.from({ length: 12 }, (_, index) => entry({ id: 100 + index, egg_id: 100 + index, label: `Label ${String.fromCharCode(97 + index)}`, egg_name: `Egg ${index}`, tags: [] }));
    const { host } = renderScreen();

    await screen.findByText('Allowed eggs (12)');
    expect(screen.getByText('Label a')).toBeTruthy();
    expect(screen.queryByText('Label k')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('Label k')).toBeTruthy();
    expect(screen.queryByText('Label a')).toBeNull();
    host.dispose();
});
