import { z } from 'zod/v4';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { ScreenInfo } from '@pixel-twin/shared';
import { EXPORT_TIMEOUT_MS, type ConnectedFile } from '../bridge';
import type { ServerDeps } from '../createServer';
import { quote } from '../design/compact';
import { exportPicture } from '../design/exportPicture';
import { queryWords, rankScreens, type MatchPlace, type ScreenMatch } from '../design/screenSearch';
import { layerLink, olderPlugin, olderPluginMessage, resolveTarget, toolError } from './common';

/** Each match's picture fits in this box (px), so a few of them stay cheap to look at. */
const PICTURE_WIDTH = 400;
const PICTURE_HEIGHT = 1200;
/** Figma's export is not asked for anything smaller than this scale. */
const MIN_SCALE = 0.02;

const PLACE_NAMES: Record<MatchPlace, string> = { name: 'name', parts: 'part names', page: 'page name', text: 'words', size: 'width' };

function describeMatch(file: ConnectedFile, m: ScreenMatch, index: number, total: number): string {
  const s = m.screen;
  const where = `on page ${quote(s.pageName)}${s.sectionName === null ? '' : `, in section ${quote(s.sectionName)}`}`;
  const places = (Object.keys(PLACE_NAMES) as MatchPlace[]).filter((p) => m.matched[p]);
  const count = places.reduce((n, p) => n + m.matched[p]!.length, 0);
  const found = places.map((p) => `${PLACE_NAMES[p]}: ${m.matched[p]!.join(', ')}`).join('; ');
  return `${index + 1}. ${quote(s.name)}: ${s.type}, ${Math.round(s.width)} × ${Math.round(s.height)} px, ${where}. `
    + `Matched ${count} of ${total} words (${found}).\n   ${layerLink(file, s.id)}`;
}

/** A small picture of a screen, as base64 PNG. */
async function picture(deps: ServerDeps, file: ConnectedFile, s: ScreenInfo): Promise<string> {
  const scale = Math.max(MIN_SCALE, Math.min(1, PICTURE_WIDTH / s.width, PICTURE_HEIGHT / Math.max(s.height, 1)));
  const pic = await exportPicture(deps.bridge, file.connectionId, { nodeId: s.id, format: 'PNG', scale });
  if (!pic.base64) throw new Error('Figma did not return a picture.');
  return pic.base64;
}

export function registerFindScreens(server: McpServer, deps: ServerDeps): void {
  server.registerTool(
    'find_screens',
    {
      description:
        'Searches every page of the open Figma file for the screens that best match some words, and returns the best matches, '
        + 'each with a link the other tools take and a small picture. Use it when the owner describes the screen, or gives a spec, '
        + 'but gives no link and selects nothing. It reads every page, which can take a while in a big file. '
        + 'Show the owner the matches and wait for them to choose before you build anything.',
      inputSchema: z.object({
        query: z.string().min(1).describe('Words that describe the screen: its likely name (such as "pricing desktop" or "checkout mobile"), '
          + 'and headings and button labels from the spec. Up to 40 words are used.'),
        link: z.string().optional().describe('A Figma link to the file. Needed only when Pixel Twin runs in more than one file.'),
        limit: z.number().int().min(1).max(6).default(3).describe('How many matches to return. Default: 3.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, link, limit }) => {
      try {
        const words = queryWords(query);
        if (words.length === 0) return toolError('The query has no words to search for. Give the screen\'s likely name and the words on it.');
        const { file } = await resolveTarget(deps, link);
        let screens: ScreenInfo[];
        try {
          screens = await deps.bridge.call(file.connectionId, 'findScreens', {}, { timeoutMs: EXPORT_TIMEOUT_MS });
        } catch (err) {
          if (olderPlugin(err, 'findScreens')) return toolError(olderPluginMessage(file, 'search for screens'));
          throw err;
        }
        const head = `Searched ${screens.length} screens in ${JSON.stringify(file.fileName)} for: ${words.join(', ')}.`;
        const matches = rankScreens(screens, words, limit);
        if (matches.length === 0) {
          return { content: [{ type: 'text', text: `${head}\nNo screen matched these words. `
            + 'Ask the owner for a link, or to select the screen in Figma. get_outline with no link and no node lists the pages.' }] };
        }
        const content: CallToolResult['content'] = [{ type: 'text', text: `${head}\n`
          + (matches.length === 1 ? 'One screen matched.' : `The ${matches.length} best matches, best first. Each picture follows its line.`) }];
        for (const [i, m] of matches.entries()) {
          let line = describeMatch(file, m, i, words.length);
          let data: string | null = null;
          try {
            data = await picture(deps, file, m.screen);
          } catch (err) {
            line += `\n   No picture: ${err instanceof Error ? err.message : String(err)}`;
          }
          content.push({ type: 'text', text: line });
          if (data) content.push({ type: 'image', data, mimeType: 'image/png' });
        }
        content.push({ type: 'text', text: 'Show the owner these matches, by name and picture, and ask which one to build. '
          + 'Build nothing until they choose. If none is right, ask for a link, or for them to select the screen in Figma.' });
        return { content };
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
