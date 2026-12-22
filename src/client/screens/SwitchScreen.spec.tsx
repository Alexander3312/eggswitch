import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { http, toast } from '@pterodactyl/sdk';
import { createExtensionTestHost, createTestServer } from '@pterodactyl/sdk/testing';
import SwitchScreen from './SwitchScreen';

const SERVER = 'abcd1234';
const URL = `/api/client/servers/${SERVER}/extensions/eggswitch/`;
const NAME = 'My server';

const FOO = { name: 'Foo', env_variable: 'FOO', default_value: 'bar', rules: 'required|string|max:20' };
const EGGS = {
    data: [
        { name: 'Minecraft', eggs: [{ id: 1, label: 'Game A', description: 'The first game', variables: [FOO] }] },
        { name: 'Source Engine', eggs: [{ id: 1, label: 'Game A', description: 'The first game', variables: [FOO] }, { id: 2, label: 'Game B', description: null, variables: [] }] },
        { name: 'Other', eggs: [{ id: 3, label: 'Game C', description: null, variables: [] }] },
    ],
    current_egg_id: 1,
    server: { backup_limit: 2, backup_used: 1, node_reachable: true },
};

let eggs: typeof EGGS;
let status: unknown;
let statusError: unknown;
let calls: string[];
let posts: { url: string; body: unknown }[];
let postError: unknown;

beforeEach(() => {
    eggs = structuredClone(EGGS);
    status = null;
    statusError = null;
    postError = null;
    calls = [];
    posts = [];
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
        calls.push(url);
        if (url === URL + 'status') {
            if (statusError) throw statusError;

            return { data: { data: status } } as never;
        }
        if (url === URL + 'eggs') return { data: eggs } as never;
        throw new Error(`unexpected request: ${url}`);
    });
    vi.spyOn(http, 'post').mockImplementation(async (url: string, body?: unknown) => {
        posts.push({ url, body });
        if (postError) throw postError;

        return { data: { data: { id: 7, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 } } } as never;
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

function renderScreen(options: { owner?: boolean; permissions?: string[]; status?: 'installing' | null } = {}) {
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, name: NAME, owner: options.owner ?? true, permissions: options.permissions ?? [], status: options.status ?? null }),
    });
    const view = render(<SwitchScreen />, { wrapper: host.Wrapper });

    return { ...view, host };
}

const choose = async (label: string) => fireEvent.click((await screen.findAllByRole('radio', { name: new RegExp(label) }))[0]!);

test('lists the games by tag, an egg with two tags under both, and marks the current one', async () => {
    const { host } = renderScreen();

    expect(await screen.findByRole('radiogroup', { name: 'Minecraft' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Source Engine' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Other' })).toBeTruthy();
    expect(screen.getAllByRole('radio', { name: /Game A/ })).toHaveLength(2);
    expect(screen.getAllByText('Current game')).toHaveLength(2);
    host.dispose();
});

test('selecting an egg selects it everywhere it appears and shows its details', async () => {
    const { host } = renderScreen();

    await choose('Game A');
    expect(screen.getAllByRole('radio', { name: /Game A/ }).every((radio) => radio.getAttribute('aria-checked') === 'true')).toBe(true);
    expect(screen.getByRole('button', { name: /Switch to Game A/ })).toBeTruthy();
    expect((screen.getByLabelText('Foo') as HTMLInputElement).value).toBe('bar');
    host.dispose();
});

test('the confirmation stays disabled until the exact server name is typed, then sends the request', async () => {
    const { host } = renderScreen();

    await choose('Game A');
    fireEvent.change(screen.getByLabelText('Foo'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /Switch to Game A/ }));

    const confirm = await screen.findByRole('button', { name: 'Switch game' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type the server name/), { target: { value: 'My serve' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type the server name/), { target: { value: NAME } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(confirm);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
        url: URL + 'reinstall',
        body: { egg_id: 1, confirm_server_name: NAME, with_backup: false, environment: { FOO: 'hello' } },
    });
    host.dispose();
});

test('the safety backup can be asked for when a slot is free', async () => {
    const { host } = renderScreen();

    await choose('Game C');
    expect(await screen.findByText(/Backups used: 1 of 2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: /safety backup/i }));
    fireEvent.click(screen.getByRole('button', { name: /Switch to Game C/ }));
    fireEvent.change(await screen.findByLabelText(/Type the server name/), { target: { value: NAME } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect((posts[0]!.body as { with_backup: boolean }).with_backup).toBe(true);
    host.dispose();
});

test('the safety backup is unavailable, and explained, when no slot is free', async () => {
    eggs.server = { backup_limit: 2, backup_used: 2, node_reachable: true };
    const { host } = renderScreen();

    await choose('Game C');
    expect(await screen.findByText(/No backup slot is free/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: /safety backup/i }).getAttribute('aria-disabled')).toBe('true');
    host.dispose();
});

test('a server that cannot make backups says so', async () => {
    eggs.server = { backup_limit: 0, backup_used: 0, node_reachable: true };
    const { host } = renderScreen();

    await choose('Game C');
    expect(await screen.findByText(/cannot make backups/)).toBeTruthy();
    host.dispose();
});

test('an unreachable node disables the switch', async () => {
    eggs.server = { backup_limit: 2, backup_used: 0, node_reachable: false };
    const { host } = renderScreen();

    await choose('Game C');
    expect(await screen.findByText(/node is currently unreachable/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /Switch to Game C/ }) as HTMLButtonElement).disabled).toBe(true);
    host.dispose();
});

test('an empty list explains that no game is available', async () => {
    eggs.data = [];
    const { host } = renderScreen();

    expect(await screen.findByText(/No game is available/)).toBeTruthy();
    host.dispose();
});

test('a request that is running replaces the form, and can be cancelled before the wipe', async () => {
    status = { id: 7, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
    const { host } = renderScreen();

    expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Cancel the switch/ }));
    await waitFor(() => expect(posts).toEqual([{ url: URL + 'cancel', body: undefined }]));
    host.dispose();
});

test('once the wipe has begun there is nothing left to cancel', async () => {
    status = { id: 7, status: 'wiping', with_backup: false, failed_reason: null, target_egg_id: 2 };
    const { host } = renderScreen();

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull();
    expect(screen.getByText(/can no longer be cancelled/)).toBeTruthy();
    host.dispose();
});

test('a 409 while a request was running keeps showing it', async () => {
    status = { id: 7, status: 'wiping', with_backup: false, failed_reason: null, target_egg_id: 2 };
    const { host } = renderScreen();

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    statusError = { response: { status: 409 } };
    await host.queryClient.invalidateQueries({ queryKey: ['eggswitch', SERVER, 'status'] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByText(/Reinstall in progress/)).toBeTruthy();
    host.dispose();
});

test('while the server installs, the extension is not called at all', async () => {
    const { host } = renderScreen({ status: 'installing' });

    expect(await screen.findByText(/being reinstalled/)).toBeTruthy();
    expect(calls).toEqual([]);
    host.dispose();
});

test('while the server installs, a status cached before the install shows the reinstall, with no Cancel', async () => {
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, name: NAME, owner: true, permissions: [], status: 'installing' }),
    });
    // Seen during the backup; the panel then refuses every read (409) until the install ends.
    host.queryClient.setQueryData(['eggswitch', SERVER, 'status'], { id: 7, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 });
    render(<SwitchScreen />, { wrapper: host.Wrapper });

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    expect(screen.queryByText(/Safety backup in progress/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull();
    expect(screen.getByText(/can no longer be cancelled/)).toBeTruthy();
    expect(calls).toEqual([]);
    host.dispose();
});

test('a recent failure shows its reason above the form', async () => {
    status = { id: 8, status: 'failed', with_backup: true, failed_reason: 'The safety backup failed, so the game switch was not started.', target_egg_id: 2 };
    const { host } = renderScreen();

    expect(await screen.findByText(/safety backup failed/)).toBeTruthy();
    expect(await screen.findAllByRole('radio', { name: /Game C/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText(/safety backup failed/)).toBeNull());
    host.dispose();
});

test('a recent success is announced', async () => {
    status = { id: 9, status: 'done', with_backup: false, failed_reason: null, target_egg_id: 2 };
    const { host } = renderScreen();

    expect(await screen.findByText(/game switch is complete/)).toBeTruthy();
    host.dispose();
});

test('a refusal of the server is shown and keeps the form', async () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    // A real axios error, as the panel's transport raises it: its message is what the user reads.
    postError = new AxiosError('Request failed', '422', undefined, undefined, {
        status: 422,
        statusText: 'Unprocessable',
        headers: {},
        config: {} as never,
        data: { errors: [{ code: 'HttpException', status: '422', detail: 'The confirmation name does not match the server name.' }] },
    });
    const { host } = renderScreen();

    await choose('Game C');
    fireEvent.click(screen.getByRole('button', { name: /Switch to Game C/ }));
    fireEvent.change(await screen.findByLabelText(/Type the server name/), { target: { value: NAME } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(String(error.mock.calls[0]?.[0])).toContain('confirmation name');
    expect(screen.getAllByRole('radio', { name: /Game C/ })).toHaveLength(1);
    host.dispose();
});

test('a subuser is told it is reserved for the owner and calls nothing', async () => {
    const { host } = renderScreen({ owner: false, permissions: ['control.console'] });

    expect(await screen.findByText(/Only the owner/)).toBeTruthy();
    expect(calls).toEqual([]);
    host.dispose();
});

async function openConfirmation(label: string) {
    await choose(label);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`Switch to ${label}`) }));

    return await screen.findByLabelText(/Type the server name/);
}

test('what is sent as the confirmation is what the user typed', async () => {
    const { host } = renderScreen();

    fireEvent.change(await openConfirmation('Game C'), { target: { value: `  ${NAME}  ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect((posts[0]!.body as { confirm_server_name: string }).confirm_server_name).toBe(NAME);
    host.dispose();
});

test('a double click sends one request only', async () => {
    const { host } = renderScreen();

    fireEvent.change(await openConfirmation('Game C'), { target: { value: NAME } });
    const confirm = screen.getByRole('button', { name: 'Switch game' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(posts).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts).toHaveLength(1);
    host.dispose();
});

test('a backup that is no longer possible is not asked for, even if it was ticked', async () => {
    const { host } = renderScreen();

    await choose('Game C');
    fireEvent.click(await screen.findByRole('switch', { name: /safety backup/i }));
    // The slots fill up meanwhile (another tab): the list is read again.
    // A new object: the query cache keeps the old data when the same (mutated) object comes back.
    eggs = { ...eggs, server: { backup_limit: 2, backup_used: 2, node_reachable: true } };
    await host.queryClient.invalidateQueries({ queryKey: ['eggswitch', SERVER, 'eggs'] });
    await screen.findByText(/No backup slot is free/);

    fireEvent.click(screen.getByRole('button', { name: /Switch to Game C/ }));
    fireEvent.change(await screen.findByLabelText(/Type the server name/), { target: { value: NAME } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect((posts[0]!.body as { with_backup: boolean }).with_backup).toBe(false);
    host.dispose();
});

test('a request that comes back failed is reported as a failure, not as a start', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => 'id');
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    vi.mocked(http.post).mockImplementation(async (url: string, body?: unknown) => {
        posts.push({ url, body });

        return { data: { data: { id: 7, status: 'failed', with_backup: false, failed_reason: 'The reinstall could not be started.', target_egg_id: 3 } } } as never;
    });
    const { host } = renderScreen();

    fireEvent.change(await openConfirmation('Game C'), { target: { value: NAME } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(error).toHaveBeenCalledWith('The reinstall could not be started.'));
    expect(success).not.toHaveBeenCalled();
    host.dispose();
});

test('after a successful request the progress replaces the form', async () => {
    const { host } = renderScreen();

    fireEvent.change(await openConfirmation('Game C'), { target: { value: NAME } });
    status = { id: 7, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 3 };
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    host.dispose();
});

test('a variable the user empties is sent empty', async () => {
    const { host } = renderScreen();

    await choose('Game A');
    fireEvent.change(screen.getByLabelText('Foo'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Switch to Game A/ }));
    fireEvent.change(await screen.findByLabelText(/Type the server name/), { target: { value: NAME } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch game' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect((posts[0]!.body as { environment: Record<string, string> }).environment).toEqual({ FOO: '' });
    host.dispose();
});

test('the end of the install reads the request again', async () => {
    status = { id: 7, status: 'wiping', with_backup: false, failed_reason: null, target_egg_id: 3 };
    const { host } = renderScreen();

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    status = { id: 7, status: 'done', with_backup: false, failed_reason: null, target_egg_id: 3 };
    host.emitWebsocket('install completed', '');

    expect(await screen.findByText(/game switch is complete/)).toBeTruthy();
    host.dispose();
});

test('a root administrator who does not own the server can switch it', async () => {
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        user: { rootAdmin: true } as never,
        server: createTestServer({ identifier: SERVER, name: NAME, owner: false, permissions: [] }),
    });
    render(<SwitchScreen />, { wrapper: host.Wrapper });

    expect(await screen.findAllByRole('radio', { name: /Game A/ })).toHaveLength(2);
    host.dispose();
});

test('a 409 on a server that is not installing says it cannot be switched now, instead of claiming a reinstall', async () => {
    statusError = { response: { status: 409 } };
    const { host } = renderScreen();

    expect(await screen.findByText(/cannot be switched right now/)).toBeTruthy();
    expect(screen.queryByText(/being reinstalled/)).toBeNull();
    host.dispose();
});

test('a status that cannot be read at all replaces the form, and can be read again', async () => {
    statusError = new AxiosError('Request failed', '500', undefined, undefined, { status: 500, data: {} } as never);
    const { host } = renderScreen();

    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    statusError = null;
    fireEvent.click(retry);

    expect(await screen.findAllByRole('radio', { name: /Game A/ })).toHaveLength(2);
    expect(calls.filter((url) => url === URL + 'status')).toHaveLength(2);
    host.dispose();
});

test('a failed read of a status already known keeps the screen', async () => {
    status = { id: 7, status: 'done', with_backup: false, failed_reason: null, target_egg_id: 3 };
    const { host } = renderScreen();

    expect(await screen.findByText(/game switch is complete/)).toBeTruthy();
    statusError = { response: { status: 500 } };
    await host.queryClient.invalidateQueries({ queryKey: ['eggswitch', SERVER, 'status'] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByText(/game switch is complete/)).toBeTruthy();
    expect(screen.getAllByRole('radio', { name: /Game A/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    host.dispose();
});

test('a running request answered by a 409 reads the server again, in case the start of the install was missed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
        status = { id: 7, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
        const { host } = renderScreen();

        expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
        const invalidate = vi.spyOn(host.queryClient, 'invalidateQueries');
        const serverReads = () => invalidate.mock.calls.filter(([filters]) => typeof filters?.predicate === 'function').length;
        await vi.advanceTimersByTimeAsync(16_000);
        // Still running, and readable: the server is not read again.
        expect(serverReads()).toBe(0);

        statusError = { response: { status: 409 } };
        await vi.advanceTimersByTimeAsync(5_000);
        await vi.advanceTimersByTimeAsync(16_000);
        expect(serverReads()).toBeGreaterThan(0);
        host.dispose();
    } finally {
        vi.useRealTimers();
    }
});

test('a cached status and egg list are read again when the screen opens', async () => {
    status = { id: 7, status: 'done', with_backup: false, failed_reason: null, target_egg_id: 3 };
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, name: NAME, owner: true, permissions: [] }),
    });
    // Fresh for the app's default staleTime, but outdated: the switch has ended and a backup slot was taken.
    host.queryClient.setQueryData(['eggswitch', SERVER, 'status'], { id: 7, status: 'wiping', with_backup: false, failed_reason: null, target_egg_id: 3 });
    host.queryClient.setQueryData(['eggswitch', SERVER, 'eggs'], structuredClone(EGGS));
    eggs = { ...eggs, server: { backup_limit: 2, backup_used: 2, node_reachable: true } };
    render(<SwitchScreen />, { wrapper: host.Wrapper });

    expect(await screen.findByText(/game switch is complete/)).toBeTruthy();
    await choose('Game C');
    expect(await screen.findByText(/No backup slot is free/)).toBeTruthy();
    expect(calls).toContain(URL + 'status');
    expect(calls).toContain(URL + 'eggs');
    host.dispose();
});

test('the safety backup switch is described by its help text', async () => {
    eggs.server = { backup_limit: 2, backup_used: 2, node_reachable: true };
    const { host } = renderScreen();

    await choose('Game C');
    const toggle = screen.getByRole('switch', { name: /safety backup/i });
    const describedBy = toggle.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toMatch(/No backup slot is free/);
    host.dispose();
});

test('each variable input is described by its help text', async () => {
    const { host } = renderScreen();

    await choose('Game A');
    const input = screen.getByLabelText('Foo');
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe('FOO · required|string|max:20');
    host.dispose();
});

test('each group of games has one tab stop and is operated with the arrow keys', async () => {
    const { host } = renderScreen();

    const group = await screen.findByRole('radiogroup', { name: 'Source Engine' });
    const radios = within(group).getAllByRole('radio');
    // Nothing selected: the first egg of the group is the tab stop.
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1]);

    radios[0]!.focus();
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true');
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0]);

    // Wraps around.
    fireEvent.keyDown(radios[1]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true');

    fireEvent.keyDown(radios[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(radios[1]);
    fireEvent.keyDown(radios[1]!, { key: 'Home' });
    expect(document.activeElement).toBe(radios[0]);
    fireEvent.keyDown(radios[0]!, { key: 'End' });
    expect(document.activeElement).toBe(radios[1]);
    host.dispose();
});

test('an egg in two groups is the tab stop of each group, at its own place in each', async () => {
    const egg = (id: number, label: string) => ({ id, label, description: null, variables: [] });
    eggs = {
        ...eggs,
        data: [
            { name: 'Minecraft', eggs: [egg(2, 'Game B'), egg(1, 'Game A')] },
            { name: 'Source Engine', eggs: [egg(1, 'Game A'), egg(2, 'Game B')] },
            { name: 'Other', eggs: [egg(3, 'Game C'), egg(4, 'Game D')] },
        ],
    } as typeof EGGS;
    const { host } = renderScreen();

    const group = async (name: string) => within(await screen.findByRole('radiogroup', { name })).getAllByRole('radio');
    const tabStops = async (name: string) => (await group(name)).map((radio) => radio.tabIndex);
    const checked = async (name: string) => (await group(name)).map((radio) => radio.getAttribute('aria-checked'));

    // Game A: second in Minecraft, first in Source Engine; "Other" falls back to its first egg.
    fireEvent.click((await group('Minecraft'))[1]!);
    expect(await tabStops('Minecraft')).toEqual([-1, 0]);
    expect(await checked('Minecraft')).toEqual(['false', 'true']);
    expect(await tabStops('Source Engine')).toEqual([0, -1]);
    expect(await checked('Source Engine')).toEqual(['true', 'false']);
    expect(await tabStops('Other')).toEqual([0, -1]);
    expect(await checked('Other')).toEqual(['false', 'false']);

    // An arrow key in "Other" moves the selection away from both copies of Game A.
    const other = await group('Other');
    other[0]!.focus();
    fireEvent.keyDown(other[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(other[1]);
    expect(await checked('Other')).toEqual(['false', 'true']);
    expect(await tabStops('Other')).toEqual([-1, 0]);
    expect(await checked('Minecraft')).toEqual(['false', 'false']);
    expect(await tabStops('Minecraft')).toEqual([0, -1]);
    expect(await checked('Source Engine')).toEqual(['false', 'false']);
    expect(await tabStops('Source Engine')).toEqual([0, -1]);

    // An arrow key in Source Engine selects Game B, which is first in Minecraft.
    const source = await group('Source Engine');
    source[0]!.focus();
    fireEvent.keyDown(source[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(source[1]);
    expect(await tabStops('Source Engine')).toEqual([-1, 0]);
    expect(await checked('Minecraft')).toEqual(['true', 'false']);
    expect(await tabStops('Minecraft')).toEqual([0, -1]);
    expect(await tabStops('Other')).toEqual([0, -1]);
    host.dispose();
});
