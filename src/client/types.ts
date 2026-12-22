/** Status of a switch request, as the backend reports it (ext_eggswitch_pending_reinstalls). */
export type RequestStatus = 'waiting_backup' | 'ready_to_wipe' | 'wiping' | 'done' | 'failed' | 'cancelled';

/** The statuses during which a request is still running (and blocks a new one). */
export const ACTIVE_STATUSES: readonly RequestStatus[] = ['waiting_backup', 'ready_to_wipe', 'wiping'];

/** The statuses in which the request can still be cancelled: the wipe is irreversible. */
export const CANCELLABLE_STATUSES: readonly RequestStatus[] = ['waiting_backup', 'ready_to_wipe'];

export interface SwitchRequest {
    id: number;
    status: RequestStatus;
    with_backup: boolean;
    failed_reason: string | null;
    target_egg_id: number;
}

/** A variable of an egg that the user may see and edit. */
export interface EggVariable {
    name: string;
    env_variable: string;
    default_value: string | null;
    rules: string;
}

export interface EggEntry {
    id: number;
    label: string;
    description: string | null;
    variables: EggVariable[];
}

/** An egg with several tags shows up in each of its groups. */
export interface EggGroup {
    name: string;
    eggs: EggEntry[];
}

export interface EggsResponse {
    data: EggGroup[];
    current_egg_id: number;
    server: {
        backup_limit: number;
        backup_used: number;
        node_reachable: boolean;
    };
}

export interface ReinstallInput {
    eggId: number;
    confirmServerName: string;
    withBackup: boolean;
    environment: Record<string, string>;
}

/** One line of the whitelist, as the administrator sees it. */
export interface AllowedEntry {
    id: number;
    egg_id: number;
    label: string;
    description: string | null;
    /** Offered in the Switch game tab. */
    self_service: boolean;
    /** Reserved for a call from another extension, never offered in the tab. */
    for_addon: boolean;
    /** Null for an egg that was deleted from the panel: the entry is kept so it can be removed. */
    egg_name: string | null;
    tags: string[];
}

/** An egg of the panel, to pick from (ids differ from one panel to another, none is typed). */
export interface PanelEgg {
    id: number;
    name: string;
    description: string | null;
    tags: string[];
}

export interface AllowedEggsResponse {
    entries: AllowedEntry[];
    eggs: PanelEgg[];
}

export interface AllowedEggInput {
    label: string;
    description: string | null;
    self_service: boolean;
    for_addon: boolean;
}
