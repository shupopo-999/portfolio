export type SectionLayout = 'stack' | 'two-columns' | 'three-columns' | 'timeline';
export type ItemLayout = 'card' | 'split' | 'accent' | 'dark' | 'skill' | 'social';
export type TextFormat = 'body' | 'label' | 'heading' | 'list' | 'tags' | 'callout';

export type PortfolioImage = {
  src: string;
  alt: string;
};

export type PortfolioBlock =
  | { id: string; type: 'text'; text: string; format?: TextFormat }
  | ({ id: string; type: 'image' } & PortfolioImage)
  | { id: string; type: 'link'; href: string; label: string };

export type PortfolioItem = {
  id: string;
  title: string;
  layout: ItemLayout;
  blocks: PortfolioBlock[];
};

export type PortfolioSection = {
  id: string;
  title: string;
  layout: SectionLayout;
  items: PortfolioItem[];
};

export type PortfolioPageData = {
  id: string;
  path: string;
  title: string;
  navLabel: string;
  subtitle?: string;
  eyebrow?: string;
  image?: PortfolioImage;
  sections: PortfolioSection[];
};

export type PortfolioDocument = { pages: PortfolioPageData[] };
export type PortfolioSnapshot = { revision: number; document: PortfolioDocument };
export type UpdatePortfolio = (change: (document: PortfolioDocument) => PortfolioDocument) => void;

export type InlineEditing = {
  pageText: (field: 'title' | 'subtitle' | 'eyebrow', value: string) => void;
  sectionTitle: (sectionId: string, value: string) => void;
  itemTitle: (sectionId: string, itemId: string, value: string) => void;
  blockText: (sectionId: string, itemId: string, blockId: string, value: string) => void;
};

export function allowsLinks(path: string) {
  return path === '/deli' || path === '/sns';
}
