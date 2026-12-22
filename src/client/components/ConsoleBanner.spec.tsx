import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { http } from '@pterodactyl/sdk';
import type { ComponentProps } from 'react';
import { createExtensionTestHost, createTestServer } from '@pterodactyl/sdk/testing';
import { setConfig } from '../config';
import ConsoleBanner from './ConsoleBanner';
import SwitchScreen from '../screens/SwitchScreen';

// The test host knows no screen: a link to the extension's own screen is replaced by a plain anchor
// that keeps its destination, so the target can still be checked.
vi.mock('@pterodactyl/sdk', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@pterodactyl/sdk')>()),
    PanelLink: ({ children, destination, ...props }: ComponentProps<'a'> & { destination: unknown }) => (
        <a href={'#details'} data-destination={JSON.stringify(destination)} {...props}>
            {children}
        </a>
    ),
}));

const SERVER = 'abcd1234';
const STATUS_URL = `/api/client/servers/${SERVER}/extensions/eggswitch/status`;

let status: unknown;
let failure: unknown;
let calls: string[];

beforeEach(() => {
    status = null;
    failure = null;
    calls = [];
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
        calls.push(url);
        if (failure) throw failure;

        return { data: { data: status } } as never;
    });
});

// Reset here rather than at the end of a test: a failing assertion must not leak into the next tests.
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    setConfig({});
    focusManager.setFocused(undefined);
});

function renderBanner(options: { owner?: boolean; status?: 'installing' | null } = {}) {
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, owner: options.owner ?? true, permissions: [], status: options.status ?? null }),
    });
    const view = render(<ConsoleBanner />, { wrapper: host.Wrapper });

    return { ...view, host };
}

test('says what is happening while a switch runs', async () => {
    status = { id: 1, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
    const { host } = renderBanner();

    expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'View details' });
    expect(JSON.parse(link.getAttribute('data-destination')!)).toEqual({ extension: 'eggswitch', screen: 'switch', params: { id: SERVER } });
    host.dispose();
});

test('while the server installs, a status cached before the install is shown as the reinstall', async () => {
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, owner: true, permissions: [], status: 'installing' }),
    });
    // Seen during the backup; the panel then refuses every read until the install ends.
    host.queryClient.setQueryData(['eggswitch', SERVER, 'status'], { id: 1, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 });
    render(<ConsoleBanner />, { wrapper: host.Wrapper });

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    expect(screen.queryByText(/Safety backup in progress/)).toBeNull();
    expect(calls).toEqual([]);
    host.dispose();
});

test('shows nothing when no switch is running', async () => {
    const { host, container } = renderBanner();

    await waitFor(() => expect(calls).toContain(STATUS_URL));
    expect(container.textContent).toBe('');
    host.dispose();
});

test('shows nothing for a finished request', async () => {
    status = { id: 1, status: 'done', with_backup: false, failed_reason: null, target_egg_id: 2 };
    const { host, container } = renderBanner();

    await waitFor(() => expect(calls).toContain(STATUS_URL));
    expect(container.textContent).toBe('');
    host.dispose();
});

test('never calls the extension for someone who cannot switch the game', async () => {
    const { host, container } = renderBanner({ owner: false });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    expect(container.textContent).toBe('');
    host.dispose();
});

test('an error never breaks the console: nothing is shown', async () => {
    failure = { response: { status: 500 } };
    const { host, container } = renderBanner();

    await waitFor(() => expect(calls).toContain(STATUS_URL));
    expect(container.textContent).toBe('');
    host.dispose();
});

test('does not call the extension while the server is installing', async () => {
    const { host } = renderBanner({ status: 'installing' });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    host.dispose();
});

test('does not call the extension while no game is offered', async () => {
    setConfig({ hasSelfService: false });
    const { host, container } = renderBanner();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    expect(container.textContent).toBe('');
    host.dispose();
});

test('no loop at rest: the request is read once when the page loads', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { host } = renderBanner();

    await waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1);
    host.dispose();
});

test('a status gone stale is read again when the browser tab regains focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { host } = renderBanner();

    await waitFor(() => expect(calls).toHaveLength(1));
    // Past the app's default staleTime (30 s), then the user leaves the tab and comes back.
    await vi.advanceTimersByTimeAsync(31_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(calls).toHaveLength(2));
    host.dispose();
});

test('a request that was seen running is followed until it ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    status = { id: 1, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
    const { host, container } = renderBanner();

    expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
    status = { id: 1, status: 'done', with_backup: true, failed_reason: null, target_egg_id: 2 };
    await vi.advanceTimersByTimeAsync(6_000);
    await waitFor(() => expect(container.textContent).toBe(''));
    const seen = calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(seen);
    host.dispose();
});

test('a cached status is read again when the console is shown', async () => {
    status = { id: 1, status: 'wiping', with_backup: false, failed_reason: null, target_egg_id: 2 };
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, owner: true, permissions: [], status: null }),
    });
    // Fresh for the app's default staleTime, but outdated: the request has moved on since.
    host.queryClient.setQueryData(['eggswitch', SERVER, 'status'], null);
    render(<ConsoleBanner />, { wrapper: host.Wrapper });

    expect(await screen.findByText(/Reinstall in progress/)).toBeTruthy();
    expect(calls).toEqual([STATUS_URL]);
    host.dispose();
});

test('a running request answered by a 409 reads the server again, in case the start of the install was missed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    status = { id: 1, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
    const { host } = renderBanner();

    expect(await screen.findByText(/Safety backup in progress/)).toBeTruthy();
    const invalidate = vi.spyOn(host.queryClient, 'invalidateQueries');
    const serverReads = () => invalidate.mock.calls.filter(([filters]) => typeof filters?.predicate === 'function').length;
    await vi.advanceTimersByTimeAsync(16_000);
    expect(serverReads()).toBe(0);

    failure = { response: { status: 409 } };
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(16_000);
    // The last known state stays on screen meanwhile.
    expect(screen.getByText(/Safety backup in progress/)).toBeTruthy();
    expect(serverReads()).toBeGreaterThan(0);
    host.dispose();
});

test('the banner and the screen mounted together poll the status once per tick, not twice', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    status = { id: 1, status: 'waiting_backup', with_backup: true, failed_reason: null, target_egg_id: 2 };
    const host = createExtensionTestHost({
        extensionId: 'eggswitch',
        prefix: 'es',
        server: createTestServer({ identifier: SERVER, owner: true, permissions: [], status: null }),
    });
    render(
        <>
            <ConsoleBanner />
            <SwitchScreen />
        </>,
        { wrapper: host.Wrapper }
    );

    expect(await screen.findAllByText(/Safety backup in progress/)).toHaveLength(2);
    // Both mounts share the first read.
    expect(calls).toEqual([STATUS_URL]);
    // Start in the middle of a tick, so that two timers out of step would show up.
    await vi.advanceTimersByTimeAsync(2_500);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(calls).toHaveLength(1 + 10);
    expect(calls.every((url) => url === STATUS_URL)).toBe(true);
    host.dispose();
});
