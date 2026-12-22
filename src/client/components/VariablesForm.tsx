import { Input, Label } from '@pterodactyl/sdk';
import type { EggVariable } from '../types';

interface Props {
    variables: EggVariable[];
    values: Record<string, string>;
    onChange: (envVariable: string, value: string) => void;
}

/** The variables the user may edit and see; defaults are pre-filled by the screen. */
export default function VariablesForm({ variables, values, onChange }: Props) {
    if (variables.length === 0) return null;

    return (
        <div className={'es:grid es:gap-3 es:sm:grid-cols-2'}>
            {variables.map((variable) => {
                const id = `es-var-${variable.env_variable}`;
                const helpId = `${id}-help`;

                return (
                    <div key={variable.env_variable} className={'es:grid es:gap-1'}>
                        <Label htmlFor={id}>{variable.name}</Label>
                        <Input
                            id={id}
                            aria-describedby={helpId}
                            value={values[variable.env_variable] ?? ''}
                            onChange={(event) => onChange(variable.env_variable, event.target.value)}
                        />
                        <p id={helpId} className={'es:text-xs es:text-muted-foreground'}>
                            <code>{variable.env_variable}</code>
                            {variable.rules ? <> · {variable.rules}</> : null}
                        </p>
                    </div>
                );
            })}
        </div>
    );
}
