import { expect, test } from 'vitest';
import { canSwitch, canUseSwitchTab } from './visibility';

const server = (owner: boolean) => ({ attributes: { server_owner: owner } }) as never;

test('the owner can switch', () => {
    expect(canSwitch({ user: { rootAdmin: false }, server: server(true) })).toBe(true);
});

test('a root administrator can switch a server they do not own', () => {
    expect(canSwitch({ user: { rootAdmin: true }, server: server(false) })).toBe(true);
});

test('a subuser cannot switch', () => {
    expect(canSwitch({ user: { rootAdmin: false }, server: server(false) })).toBe(false);
});

test('there is no server on a page without one', () => {
    expect(canSwitch({ user: { rootAdmin: false }, server: undefined })).toBe(false);
});

test('the tab is hidden once the backend says no game is offered', () => {
    const base = { user: { rootAdmin: false }, server: server(true) };

    expect(canUseSwitchTab({ ...base, config: { hasSelfService: false } })).toBe(false);
    expect(canUseSwitchTab({ ...base, config: { hasSelfService: true } })).toBe(true);
});

test('the tab stays visible when the configuration is missing', () => {
    expect(canUseSwitchTab({ user: { rootAdmin: false }, server: server(true), config: {} })).toBe(true);
});

test('the tab is hidden for someone who cannot switch, whatever the configuration', () => {
    expect(canUseSwitchTab({ user: { rootAdmin: false }, server: server(false), config: { hasSelfService: true } })).toBe(false);
});
