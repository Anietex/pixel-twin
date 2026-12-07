import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type WebSocket from 'ws';
import type { Client } from '@modelcontextprotocol/client';
import { PluginBridge } from '../src/bridge';
import { compareNote, planCount } from '../src/progress';
import { connectTestClient, noBrowser, startFakePlugin } from './helpers/mcp';

let workDir: string;
beforeEach(async () => { workDir = await mkdtemp(path.join(tmpdir(), 'pixel-twin-progress-')); });
afterEach(async () => { await rm(workDir, { recursive: true, force: true }); });

test('planCount counts the ticked and open boxes in the plan, and is null without a plan or boxes', async () => {
  expect(await planCount(workDir)).toBeNull();
  await mkdir(path.join(workDir, '.pixel-twin'));
  const plan = path.join(workDir, '.pixel-twin', 'plan.md');
  await writeFile(plan, '# Pixel Twin plan\n- Button: shared\n');
  expect(await planCount(workDir)).toBeNull();
  await writeFile(plan, '## Sections, top to bottom\n- [x] "Nav"\n- [X] "Hero"\n* [ ] "Footer"\n- [ ] "FAQ"\n');
  expect(await planCount(workDir)).toEqual({ done: 2, total: 4 });
});

test('compareNote says in a few words what compare found', () => {
  expect(compareNote({ pass: true, total: 0, width: 1440 })).toBe('Compare at 1440 px passes');
  expect(compareNote({ pass: false, total: 1, width: 390 })).toBe('Compare at 390 px: 1 difference left');
  expect(compareNote({ pass: false, total: 12, width: 1440 }, 'hover')).toBe('Compare at 1440 px (hover): 12 differences left');
  expect(compareNote({ pass: false, total: 0, width: 1440 })).toBe('Compare at 1440 px: not passing yet');
});

test('clean_up tells every Pixel Twin window that the build is finished', async () => {
  const bridge = new PluginBridge({ port: 0, hosts: ['127.0.0.1'], timeoutMs: 1000, secret: 'test-secret' });
  await bridge.start();
  const sockets: WebSocket[] = [];
  let client: Client | undefined;
  try {
    const shown: unknown[] = [];
    sockets.push(await startFakePlugin(bridge, { type: 'hello', fileName: 'F', fileKey: 'K', editorType: 'figma', pluginVersion: '0.3.0' },
      (method, params) => { if (method === 'showProgress') shown.push(params); return { zoomed: false }; }));
    client = await connectTestClient({ bridge, bridgeError: null, workDir, browser: noBrowser });
    await client.callTool({ name: 'clean_up', arguments: {} });
    for (let end = Date.now() + 2000; shown.length === 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
    expect(shown).toEqual([{ nodeId: null, title: 'Build finished', detail: 'The agent is writing its report.', zoom: false }]);
  } finally {
    await client?.close();
    sockets.forEach((s) => s.terminate());
    await bridge.stop();
  }
});
