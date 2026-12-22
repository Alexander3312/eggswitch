import type { KeyboardEvent } from 'react';
import { Badge } from '@pterodactyl/sdk';
import type { EggGroup } from '../types';

interface Props {
    groups: EggGroup[];
    currentEggId: number;
    selectedId: number | null;
    onSelect: (eggId: number) => void;
}

/** The keys that move within a radio group, and where each one goes from `index` among `count`. */
const MOVES: Record<string, (index: number, count: number) => number> = {
    ArrowDown: (index, count) => (index + 1) % count,
    ArrowRight: (index, count) => (index + 1) % count,
    ArrowUp: (index, count) => (index - 1 + count) % count,
    ArrowLeft: (index, count) => (index - 1 + count) % count,
    Home: () => 0,
    End: (_index, count) => count - 1,
};

/**
 * The offered games, one group per tag. An egg with several tags appears under each of
 * them: it is chosen by its id, never by the group it was clicked in, so every copy of a
 * selected egg shows as selected.
 *
 * Each group is a radio group as WAI-ARIA describes it: one tab stop per group (the selected
 * egg, or the first one when none of the group is selected), and the arrow keys move the
 * focus and the selection within the group, wrapping around; Home and End go to the ends.
 */
export default function EggPicker({ groups, currentEggId, selectedId, onSelect }: Props) {
    const move = (event: KeyboardEvent<HTMLButtonElement>, eggs: EggGroup['eggs'], index: number) => {
        const next = MOVES[event.key]?.(index, eggs.length);
        if (next === undefined) return;
        event.preventDefault();

        const radios = event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        radios?.[next]?.focus();
        onSelect(eggs[next]!.id);
    };

    return (
        <div className={'es:grid es:gap-4'}>
            {groups.map((group, groupIndex) => {
                const selectedIndex = group.eggs.findIndex((egg) => egg.id === selectedId);
                const tabStop = selectedIndex === -1 ? 0 : selectedIndex;

                // A real "Other" tag and the untagged eggs ("Other (no tag)") are distinct groups; a tag could still be named
                // like another group (e.g. "Other (no tag)" itself), so the key also takes the position.
                return (
                    <div key={`${groupIndex}:${group.name}`} role={'radiogroup'} aria-label={group.name} className={'es:grid es:gap-2'}>
                        <h3 className={'es:text-sm es:font-semibold es:text-muted-foreground'}>{group.name}</h3>
                        <div className={'es:grid es:gap-2 es:sm:grid-cols-2 es:lg:grid-cols-3'}>
                            {group.eggs.map((egg, index) => {
                                const selected = egg.id === selectedId;

                                return (
                                    <button
                                        key={egg.id}
                                        type={'button'}
                                        role={'radio'}
                                        aria-checked={selected}
                                        tabIndex={index === tabStop ? 0 : -1}
                                        onClick={() => onSelect(egg.id)}
                                        onKeyDown={(event) => move(event, group.eggs, index)}
                                        className={`es:rounded-md es:border es:p-3 es:text-left es:transition-colors ${
                                            selected ? 'es:border-primary es:bg-accent' : 'es:border-border es:bg-card es:hover:border-primary'
                                        }`}
                                    >
                                        <span className={'es:flex es:items-center es:justify-between es:gap-2'}>
                                            <span className={'es:font-medium es:text-foreground'}>{egg.label}</span>
                                            {egg.id === currentEggId && (
                                                <Badge tone={'success'} variant={'soft'} size={'sm'}>
                                                    Current game
                                                </Badge>
                                            )}
                                        </span>
                                        {egg.description ? <span className={'es:mt-1 es:line-clamp-2 es:block es:text-xs es:text-muted-foreground'}>{egg.description}</span> : null}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
