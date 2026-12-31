import type { SectionBlock, SiteElement } from './types';

/** Re-key only owned identities. Shared media, collection and navigation references stay intact. */
export function duplicateElement(element: SiteElement): SiteElement {
  return { ...structuredClone(element), id: crypto.randomUUID() };
}

export function duplicateSection(section: SectionBlock): SectionBlock {
  const copy = structuredClone(section);
  return {
    ...copy,
    id: crypto.randomUUID(),
    name: `${copy.name.slice(0, 75).trimEnd()} copy`,
    items: copy.items.map((placement) => ({
      ...placement,
      id: crypto.randomUUID(),
      element: duplicateElement(placement.element),
    })),
  };
}
