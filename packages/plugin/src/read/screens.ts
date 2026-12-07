import type { ScreenInfo } from '@pixel-twin/shared';

/** Layer types that can be a screen. */
const SCREEN_TYPES = ['FRAME', 'COMPONENT', 'INSTANCE'];
/** At most this many characters of a screen's words are sent, so a big file stays quick to search. */
export const MAX_SCREEN_TEXT = 2000;
/** At most this many names of a screen's own layers are sent. */
export const MAX_SCREEN_PARTS = 40;

function describeScreen(node: SceneNode, page: PageNode, sectionName: string | null): ScreenInfo {
  const kids = 'children' in node ? (node as ChildrenMixin).children : [];
  const texts: string[] = [];
  const seen = new Set<string>();
  let length = 0;
  const all = 'findAllWithCriteria' in node ? (node as FrameNode).findAllWithCriteria({ types: ['TEXT'] }) : [];
  for (const t of all) {
    if (length >= MAX_SCREEN_TEXT) break;
    const words = (t as TextNode).characters.replace(/\s+/g, ' ').trim();
    if (!words || seen.has(words)) continue;
    seen.add(words);
    texts.push(words.slice(0, MAX_SCREEN_TEXT - length));
    length += words.length;
  }
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    width: node.width,
    height: node.height,
    visible: node.visible !== false,
    pageId: page.id,
    pageName: page.name,
    sectionName,
    parts: kids.slice(0, MAX_SCREEN_PARTS).map((k) => k.name),
    texts,
  };
}

/**
 * Lists the layers that may be screens on every page: frames, components and instances at the top of a page,
 * or directly inside a Figma section there. Each page is loaded first, which can take a while in a big file.
 */
export async function findScreens(api: PluginAPI): Promise<ScreenInfo[]> {
  const screens: ScreenInfo[] = [];
  for (const page of api.root.children) {
    await page.loadAsync();
    for (const top of page.children) {
      if (top.type === 'SECTION') {
        for (const inner of top.children) {
          if (SCREEN_TYPES.includes(inner.type)) screens.push(describeScreen(inner, page, top.name));
        }
      } else if (SCREEN_TYPES.includes(top.type)) {
        screens.push(describeScreen(top, page, null));
      }
    }
  }
  return screens;
}
