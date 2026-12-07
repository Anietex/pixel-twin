import type { PluginMethods, Progress } from '@pixel-twin/shared';
import { pageOf } from './read/loadNode';

type Params = PluginMethods['showProgress']['params'];

/**
 * Shows what the agent is working on in the Pixel Twin window. With zoom, it also moves Figma's view to that
 * section, but only when the section is on the page the owner is on. It never changes the file, the
 * selection or the page.
 */
export async function showProgress(api: PluginAPI, params: Params): Promise<PluginMethods['showProgress']['result']> {
  const note: Progress = { type: 'progress', title: String(params.title ?? ''), detail: String(params.detail ?? '') };
  api.ui.postMessage(note);
  if (!params.zoom || typeof params.nodeId !== 'string') return { zoomed: false };
  const node = await api.getNodeByIdAsync(params.nodeId);
  if (!node || node.type === 'PAGE' || node.type === 'DOCUMENT') return { zoomed: false };
  if (pageOf(node)?.id !== api.currentPage.id) return { zoomed: false };
  api.viewport.scrollAndZoomIntoView([node as SceneNode]);
  return { zoomed: true };
}
