import { z } from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { FigmaSelection, SelectedLayer } from '@pixel-twin/shared';
import type { ConnectedFile } from '../bridge';
import type { ServerDeps } from '../createServer';
import { layerLink, olderPlugin, olderPluginMessage, resolveTarget, toolError } from './common';

/** How many selected layers the status line names. */
const STATUS_NAMES = 3;
/** How long status waits for each plugin to say what is selected (ms), so a busy plugin doesn't hold it up. */
const STATUS_WAIT_MS = 3000;

/** The plain explanation when the plugin can't read the selection, or the error itself. */
function selectionError(file: ConnectedFile, err: unknown): string {
  if (olderPlugin(err, 'getSelection')) return olderPluginMessage(file, 'read the selection');
  return err instanceof Error ? err.message : String(err);
}

/** For status: what is selected in a file, in a few words, and whether anything is. It never throws. */
export async function selectionLine(deps: ServerDeps, file: ConnectedFile): Promise<{ text: string; selected: boolean }> {
  let selection: FigmaSelection;
  try {
    selection = await deps.bridge.call(file.connectionId, 'getSelection', {}, { timeoutMs: STATUS_WAIT_MS });
  } catch (err) {
    return { text: `selection unknown${olderPlugin(err, 'getSelection') ? ', as this plugin build is older: build it again and re-run it' : ''}`, selected: false };
  }
  if (!Array.isArray(selection?.layers)) return { text: 'selection unknown', selected: false };
  const page = `on page ${JSON.stringify(selection.pageName)}`;
  if (selection.total === 0) return { text: `nothing selected ${page}`, selected: false };
  if (selection.total === 1) {
    return { text: `${JSON.stringify(selection.layers[0].name)} (${selection.layers[0].type}) selected ${page}`, selected: true };
  }
  const names = selection.layers.slice(0, STATUS_NAMES).map((l) => JSON.stringify(l.name)).join(', ');
  return { text: `${selection.total} layers selected ${page}: ${names}${selection.total > STATUS_NAMES ? ', …' : ''}`, selected: true };
}

function describeLayer(file: ConnectedFile, layer: SelectedLayer, index: number): string {
  const where = layer.path.length === 0 ? 'at the top of the page' : `in ${layer.path.map((n) => JSON.stringify(n)).join(' / ')}`;
  return `${index + 1}. ${JSON.stringify(layer.name)}: ${layer.type}, ${Math.round(layer.width)} × ${Math.round(layer.height)} px, ${where}`
    + `${layer.visible ? '' : ', hidden'}\n   `
    + layerLink(file, layer.id);
}

export function registerSelection(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'get_selection',
    {
      description:
        'Lists the layers the owner has selected in Figma right now (on the page they are on), with a link to each that the other tools take. '
        + 'Use it when the owner says "the selected section" or "this frame" instead of giving a link.',
      inputSchema: z.object({
        link: z.string().optional().describe('A Figma link to the file. Needed only when Pixel Twin runs in more than one file.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ link }) => {
      if (deps.bridgeError) return toolError(deps.bridgeError.message);
      let file: ConnectedFile;
      try {
        file = (await resolveTarget(deps, link)).file;
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
      let selection: FigmaSelection;
      try {
        selection = await deps.bridge.call(file.connectionId, 'getSelection', {});
      } catch (err) {
        return toolError(selectionError(file, err));
      }
      const fileName = JSON.stringify(file.fileName);
      const pageName = JSON.stringify(selection.pageName);
      if (selection.total === 0) {
        return { content: [{ type: 'text', text: `Nothing is selected on page ${pageName} in ${fileName}. `
          + 'Ask the owner to select the section in Figma, then call get_selection again.' }] };
      }
      const count = selection.total === 1 ? '1 layer' : `${selection.total} layers`;
      const partial = selection.layers.length < selection.total ? ` The first ${selection.layers.length} are listed.` : '';
      const text = `Selected in ${fileName}, page ${pageName}: ${count}.${partial}\n`
        + `${selection.layers.map((l, i) => describeLayer(file, l, i)).join('\n')}\n`
        + 'Pass a layer\'s link to get_section, get_screenshot, compare and the other tools. '
        + 'Before building, tell the owner which layer you will build, by name, in case the selection is not what they meant.';
      return { content: [{ type: 'text', text }] };
    },
  );
}
