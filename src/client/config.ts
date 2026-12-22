import type { ExtensionConfig } from '@pterodactyl/sdk';

let config: ExtensionConfig = {};

/** The frontend configuration delivered to `setup`: screens and slots do not receive it directly. */
export function setConfig(value: ExtensionConfig): void {
    config = value;
}

export function getConfig(): ExtensionConfig {
    return config;
}
