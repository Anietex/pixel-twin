import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Bridge, ConnectedFile } from './bridge';
import { PLAN_FILE, WORK_FOLDER } from './workFiles';

/** How long a progress note may wait for the plugin (ms). Nothing waits for it. */
const PROGRESS_WAIT_MS = 2000;
/** Longest section name shown in the Pixel Twin window. */
const MAX_NAME_CHARS = 60;
/** The section last shown in each Pixel Twin window, so Figma zooms only when the agent moves to another one. */
const lastShown = new Map<string, string>();

/** How many sections the plan's checklist has, and how many are ticked, or null without a plan or a checklist. */
export async function planCount(workDir: string): Promise<{ done: number; total: number } | null> {
  const text = await readFile(path.join(workDir, WORK_FOLDER, PLAN_FILE), 'utf8').catch(() => null);
  if (text === null) return null;
  const boxes = [...text.matchAll(/^\s*[-*] \[([ xX])\]/gm)];
  if (boxes.length === 0) return null;
  return { done: boxes.filter((b) => b[1] !== ' ').length, total: boxes.length };
}

/** What compare found, in a few words for the owner. */
export function compareNote(reply: { pass: boolean; total: number; width: number }, stateKind?: string): string {
  const what = `Compare at ${reply.width} px${stateKind ? ` (${stateKind})` : ''}`;
  if (reply.pass) return `${what} passes`;
  if (reply.total === 0) return `${what}: not passing yet`;
  return `${what}: ${reply.total} ${reply.total === 1 ? 'difference' : 'differences'} left`;
}

/**
 * Shows the section the agent is working on in the Pixel Twin window, with the plan's count when there is
 * one, and zooms Figma to it when the agent moves to another section. With no section, it says the build is
 * finished. It never throws and nothing waits for it: an older plugin, or a busy one, just shows nothing.
 */
export function showProgress(
  deps: { bridge: Pick<Bridge, 'call'>; workDir: string },
  file: ConnectedFile,
  section: { nodeId: string; name: string } | null,
  detail: string,
): void {
  void (async () => {
    const count = await planCount(deps.workDir);
    const name = section && (section.name.length > MAX_NAME_CHARS ? `${section.name.slice(0, MAX_NAME_CHARS)}…` : section.name);
    const title = (section ? `Building "${name}"` : 'Build finished')
      + (count ? ` (${count.done} of ${count.total} sections done)` : '');
    const zoom = section !== null && lastShown.get(file.connectionId) !== section.nodeId;
    if (section) lastShown.set(file.connectionId, section.nodeId);
    else lastShown.delete(file.connectionId);
    await deps.bridge.call(file.connectionId, 'showProgress', { nodeId: section?.nodeId ?? null, title, detail, zoom }, { timeoutMs: PROGRESS_WAIT_MS });
  })().catch(() => undefined);
}
