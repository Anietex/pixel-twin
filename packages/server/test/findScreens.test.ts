import type WebSocket from 'ws';
import type { Client } from '@modelcontextprotocol/client';
import { parseFigmaLink, type PluginMethod, type ScreenInfo } from '@pixel-twin/shared';
import { PluginBridge } from '../src/bridge';
import type { ServerDeps } from '../src/createServer';
import { MAX_QUERY_WORDS, queryWords, rankScreens } from '../src/design/screenSearch';
import { connectTestClient, noBrowser, startFakePlugin } from './helpers/mcp';

const screen = (over: Partial<ScreenInfo>): ScreenInfo => ({
  id: '1:1', name: 'Frame 1', type: 'FRAME', width: 1440, height: 3000, visible: true,
  pageId: '0:1', pageName: 'Website', sectionName: null, parts: [], texts: [], ...over,
});

test('queryWords keeps the useful words once, in lower case and without accents', () => {
  expect(queryWords('Build the Pricing page: plans, PLANS and Café!')).toEqual(['pricing', 'plans', 'cafe']);
  expect(queryWords(Array.from({ length: 50 }, (_, i) => `w${i}`).join(' '))).toHaveLength(MAX_QUERY_WORDS);
});

test('rankScreens puts a name match above part names, page names and words, and meets word forms', () => {
  const screens = [
    screen({ id: '1', name: 'Home', texts: ['See our pricing'] }),
    screen({ id: '2', name: 'Price – Desktop' }),
    screen({ id: '3', name: 'Landing', parts: ['Pricing table'] }),
  ];
  const ranked = rankScreens(screens, queryWords('pricing'), 5);
  expect(ranked.map((m) => [m.screen.id, m.score])).toEqual([['2', 3], ['3', 2], ['1', 1]]);
  expect(ranked[0].matched).toEqual({ name: ['pricing'] });
});

test('rankScreens adds a match per word, reads the width as desktop, tablet or mobile, and keeps the file order on ties', () => {
  const screens = [
    screen({ id: 'd', name: 'Checkout' }),
    screen({ id: 'm', name: 'Checkout', width: 390, sectionName: 'Flows' }),
    screen({ id: 't', name: 'Checkout', width: 768 }),
  ];
  expect(rankScreens(screens, queryWords('checkout mobile'), 5).map((m) => [m.screen.id, m.score])).toEqual([['m', 4], ['d', 3], ['t', 3]]);
  expect(rankScreens(screens, queryWords('checkout flows'), 5)[0].matched).toEqual({ name: ['checkout', 'flows'] });
  expect(rankScreens(screens, queryWords('checkout'), 2)).toHaveLength(2);
});

test('rankScreens leaves out hidden screens, narrow layers and screens that match nothing', () => {
  const screens = [
    screen({ id: 'hidden', name: 'Pricing', visible: false }),
    screen({ id: 'button', name: 'Pricing button', width: 120, height: 40 }),
    screen({ id: 'other', name: 'About' }),
  ];
  expect(rankScreens(screens, queryWords('pricing desktop'), 5)).toEqual([]);
});

describe('find_screens', () => {
  let bridge: PluginBridge;
  let sockets: WebSocket[];
  let client: Client;
  let calls: { method: PluginMethod; params: any }[];

  beforeEach(async () => {
    sockets = [];
    calls = [];
    bridge = new PluginBridge({ port: 0, hosts: ['127.0.0.1'], timeoutMs: 1000, secret: 'test-secret' });
    await bridge.start();
  });
  afterEach(async () => {
    await client?.close();
    sockets.forEach((s) => s.terminate());
    await bridge.stop();
  });

  const deps = (): ServerDeps => ({ bridge, bridgeError: null, workDir: process.cwd(), browser: noBrowser });
  const texts = (res: any): string => res.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  const SCREENS = [
    screen({ id: '2:1', name: 'Pricing – Desktop', texts: ['Simple pricing', 'Monthly', 'Yearly'], parts: ['Hero', 'Plans'] }),
    screen({ id: '2:2', name: 'Pricing – Mobile', width: 390, height: 2400, texts: ['Simple pricing', 'Monthly'] }),
    screen({ id: '3:1', name: 'About', pageId: '0:2', pageName: 'Company', texts: ['Our team'] }),
  ];
  const openFile = (fileName: string, fileKey: string | null, answer: (method: PluginMethod, params: any) => unknown = () => SCREENS) =>
    startFakePlugin(bridge, { type: 'hello', fileName, fileKey, editorType: 'figma', pluginVersion: '0.3.0' }, (method, params) => {
      calls.push({ method, params });
      if (method === 'findScreens') return answer(method, params);
      if (method === 'exportNode') return { base64: Buffer.from(`picture of ${(params as any).nodeId}`).toString('base64') };
      if (method === 'showProgress') return { zoomed: false };
      throw new Error(`Unexpected request: ${method}`);
    });

  test('lists the best matches with a link and a small picture each, then asks the owner to choose', async () => {
    sockets.push(await openFile('Website v2', 'AbC123'));
    client = await connectTestClient(deps());
    const res: any = await client.callTool({ name: 'find_screens', arguments: { query: 'Pricing page, desktop. Monthly and yearly plans' } });
    expect(res.isError).toBeFalsy();
    expect(res.content.map((c: any) => c.type)).toEqual(['text', 'text', 'image', 'text', 'image', 'text']);
    const out = texts(res);
    expect(out).toContain('Searched 3 screens in "Website v2" for: pricing, desktop, monthly, yearly, plans.');
    expect(out).toContain('The 2 best matches, best first.');
    expect(out).toContain('1. "Pricing – Desktop": FRAME, 1440 × 3000 px, on page "Website". Matched 5 of 5 words '
      + '(name: pricing, desktop; part names: plans; words: monthly, yearly).');
    expect(out).toContain('2. "Pricing – Mobile": FRAME, 390 × 2400 px');
    const links = [...out.matchAll(/https:\/\/\S+/g)].map((m) => parseFigmaLink(m[0]));
    expect(links.map((l) => [l.fileKey, l.nodeId])).toEqual([['AbC123', '2:1'], ['AbC123', '2:2']]);
    expect(Buffer.from(res.content[2].data, 'base64').toString()).toBe('picture of 2:1');
    expect(out).toContain('Build nothing until they choose.');
    // Each picture fits in 400 × 1200 px.
    const exports = calls.filter((c) => c.method === 'exportNode').map((c) => c.params);
    expect(exports[0]).toEqual({ nodeId: '2:1', format: 'PNG', scale: 400 / 1440 });
    expect(exports[1].scale).toBeCloseTo(1200 / 2400);
  });

  test('says so when nothing matches, and gives the node id when the file key is not known', async () => {
    sockets.push(await openFile('No Key', null));
    client = await connectTestClient(deps());
    const none = texts(await client.callTool({ name: 'find_screens', arguments: { query: 'checkout' } }));
    expect(none).toContain('No screen matched these words.');
    const one = texts(await client.callTool({ name: 'find_screens', arguments: { query: 'about us', limit: 1 } }));
    expect(one).toContain('One screen matched.');
    expect(one).not.toContain('https://');
    expect(one).toContain('nodeId "3:1"');
  });

  test('a picture Figma fails to make is noted, and the matches still come back', async () => {
    sockets.push(await startFakePlugin(bridge, { type: 'hello', fileName: 'F', fileKey: 'K', editorType: 'figma', pluginVersion: '0.3.0' },
      (method) => {
        if (method === 'findScreens') return SCREENS;
        throw new Error('Export failed');
      }));
    client = await connectTestClient(deps());
    const res: any = await client.callTool({ name: 'find_screens', arguments: { query: 'about' } });
    expect(res.content.map((c: any) => c.type)).toEqual(['text', 'text', 'text']);
    expect(texts(res)).toContain('No picture: Figma could not make a picture of layer 3:1. It failed twice.');
  });

  test('needs a link when Pixel Twin runs in several files, and uses it to pick one', async () => {
    sockets.push(await openFile('One', 'K1', () => [screen({ id: '1:1', name: 'Pricing in one' })]));
    sockets.push(await openFile('Two', 'K2', () => [screen({ id: '2:1', name: 'Pricing in two' })]));
    client = await connectTestClient(deps());
    const unsure: any = await client.callTool({ name: 'find_screens', arguments: { query: 'pricing' } });
    expect(unsure.isError).toBe(true);
    expect(texts(unsure)).toContain('Pixel Twin runs in 2 Figma files: "One", "Two"');
    const picked = await client.callTool({ name: 'find_screens', arguments: { query: 'pricing', link: 'https://www.figma.com/design/K2/Two' } });
    expect(texts(picked)).toContain('"Pricing in two"');
  });

  test('explains an older plugin build, and a query with no words to search for', async () => {
    sockets.push(await openFile('Old', 'K1', () => { throw new Error('Unknown request: findScreens'); }));
    client = await connectTestClient(deps());
    const old: any = await client.callTool({ name: 'find_screens', arguments: { query: 'pricing' } });
    expect(old.isError).toBe(true);
    expect(texts(old)).toContain('older build that can\'t search for screens');
    const empty: any = await client.callTool({ name: 'find_screens', arguments: { query: 'the page' } });
    expect(empty.isError).toBe(true);
    expect(texts(empty)).toContain('no words to search for');
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'find_screens')?.annotations?.readOnlyHint).toBe(true);
  });

  test('get_outline takes no link when Pixel Twin runs in one file, with or without a node id', async () => {
    const pages = [{ id: '0:1', name: 'Website', type: 'PAGE', x: 0, y: 0, width: 0, height: 0, visible: true, childCount: 0 }];
    sockets.push(await startFakePlugin(bridge, { type: 'hello', fileName: 'Only', fileKey: null, editorType: 'figma', pluginVersion: '0.3.0' },
      (method, params) => { calls.push({ method, params }); return pages; }));
    client = await connectTestClient(deps());
    expect(texts(await client.callTool({ name: 'get_outline', arguments: {} }))).toContain('"Website"');
    await client.callTool({ name: 'get_outline', arguments: { nodeId: '5-1', depth: 1 } });
    expect(calls.filter((c) => c.method === 'getOutline').map((c) => c.params)).toEqual([{ nodeId: null, depth: 2 }, { nodeId: '5:1', depth: 1 }]);
  });
});
