import type { PortfolioBlock, PortfolioItem, PortfolioPageData, PortfolioSection } from './model';

export type PageDropPosition = 'before' | 'after';
export const MAX_ITEM_IMAGES = 5;

export function createPage(title: string): PortfolioPageData {
  const id = crypto.randomUUID();
  const name = title.trim();
  return { id, path: '/pages/' + id, title: name, navLabel: name, sections: [] };
}

export function createSection(): PortfolioSection {
  return { id: crypto.randomUUID(), title: '新しいセクション', layout: 'stack', items: [] };
}

export function createImageBlock(): Extract<PortfolioBlock, { type: 'image' }> {
  return { id: crypto.randomUUID(), type: 'image', src: '', alt: '' };
}

export function canAddItemImage(item: PortfolioItem) {
  return item.blocks.filter(block => block.type === 'image').length < MAX_ITEM_IMAGES;
}

export function appendItemImage(item: PortfolioItem, image: ReturnType<typeof createImageBlock>): PortfolioItem {
  return canAddItemImage(item) ? { ...item, blocks: [...item.blocks, image] } : item;
}

export function createItem(): PortfolioItem {
  return {
    id: crypto.randomUUID(),
    title: '新しい項目',
    layout: 'card',
    blocks: [{ id: crypto.randomUUID(), type: 'text', text: '', format: 'body' }, createImageBlock()],
  };
}

export function movePortfolioPage(
  pages: PortfolioPageData[],
  sourcePath: string,
  targetPath: string,
  position: PageDropPosition,
): PortfolioPageData[] {
  const sourceIndex = pages.findIndex(page => page.path === sourcePath);
  const targetIndex = pages.findIndex(page => page.path === targetPath);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return pages;

  const destination = targetIndex + (position === 'after' ? 1 : 0) - (sourceIndex < targetIndex ? 1 : 0);
  if (destination === sourceIndex) return pages;

  const reordered = pages.slice();
  const [page] = reordered.splice(sourceIndex, 1);
  reordered.splice(destination, 0, page);
  return reordered;
}

export function movePortfolioItem(
  page: PortfolioPageData,
  itemId: string,
  targetSectionId: string,
  beforeItemId: string | null,
): PortfolioPageData {
  const source = page.sections.find(section => section.items.some(item => item.id === itemId));
  const target = page.sections.find(section => section.id === targetSectionId);
  if (!source || !target || beforeItemId === itemId) return page;

  const sourceIndex = source.items.findIndex(item => item.id === itemId);
  const item = source.items[sourceIndex];
  const remainingSourceItems = source.items.filter(entry => entry.id !== itemId);
  const targetItems = target === source ? remainingSourceItems : target.items;
  const targetIndex = beforeItemId === null
    ? targetItems.length
    : targetItems.findIndex(entry => entry.id === beforeItemId);
  if (targetIndex < 0 || (source === target && sourceIndex === targetIndex)) return page;

  const reorderedItems = targetItems.slice();
  reorderedItems.splice(targetIndex, 0, item);
  return {
    ...page,
    sections: page.sections.map(section => {
      if (section === target) return { ...section, items: reorderedItems };
      if (section === source) return { ...section, items: remainingSourceItems };
      return section;
    }),
  };
}
