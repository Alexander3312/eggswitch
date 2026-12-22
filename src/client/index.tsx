import './styles.css';
import { definePterodactylExtension } from '@pterodactyl/sdk';
import ConsoleBanner from './components/ConsoleBanner';
import { setConfig } from './config';
import { canUseSwitchTab } from './visibility';

export default definePterodactylExtension({
    setup({ screens, slots, config }) {
        setConfig(config);

        // Paths, navigation and `when.runtime` are declared in extension.json ui.screens.
        screens.register('switch', () => import('./screens/SwitchScreen'), {
            visible: ({ user, server, config: current }) => canUseSwitchTab({ user, server, config: current }),
        });

        screens.register('allowed-eggs', () => import('./screens/AllowedEggsScreen'));

        slots.register('server.console.before', ConsoleBanner);
    },
});
