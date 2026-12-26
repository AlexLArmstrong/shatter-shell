import type { Desktop } from './utils/desktop.js';

import { drag_in_overview } from './utils/mouse.js';

/** Tests that windows can be dragged onto a workspace and between two workspaces in the overview. */
export async function run(desktop: Desktop) {
    await desktop.open_window('stays');
    const dragged = await desktop.open_window('dragged');
    await desktop.switch_to_workspace(1);
    const other = await desktop.open_window('other');
    await desktop.switch_to_workspace(0);
    await desktop.settle();

    await drag_in_overview(dragged, { before_workspace: 1 });
    await desktop.settle();
    desktop.expect(dragged.workspace === 1, `Isn't on a new workspace: ${dragged.summary}`);
    desktop.expect(other.workspace === 2, `Isn't behind the new workspace: ${other.summary}`);

    await desktop.switch_to_workspace(1);
    await desktop.settle();
    await drag_in_overview(dragged, { onto_workspace: 0 });
    await desktop.settle();
    desktop.expect(dragged.workspace === 0, `Isn't back on the first workspace: ${dragged.summary}`);
}
