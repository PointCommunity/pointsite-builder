// @vitest-environment node
import { dataToSection } from '../../src/client/editor/puck-document';
import { normalizePuckDuplicate } from '../../src/client/editor/puck-duplicate';
import { duplicateSection } from '../../src/site-kit/duplicate-section';
import { SectionBlockSchema } from '../../src/site-kit/schema';
import type { SectionBlock } from '../../src/site-kit/types';
import { duplicateWithPuck, eldership } from '../fixtures/puck-duplicate';

function withoutIds(section: SectionBlock) {
  return {
    ...section,
    id: '',
    items: section.items.map((item) => ({ ...item, id: '', element: { ...item.element, id: '' } })),
  };
}
function ids(sections: SectionBlock[]) {
  return sections.flatMap((section) => [
    section.id,
    ...section.items.flatMap((item) => [item.id, item.element.id]),
  ]);
}

describe('actual Puck compatibility card duplication', () => {
  it('reproduces the original nested reducer failure exactly, then duplicates as a valid sibling section', () => {
    const original = eldership();
    const { next, previous, action, reduce } = duplicateWithPuck(original, true);
    const raw = next.data.content.map(dataToSection);
    const failure = SectionBlockSchema.safeParse(raw[0]);
    expect(failure.success).toBe(false);
    expect(!failure.success && failure.error.issues).toContainEqual(
      expect.objectContaining({
        path: ['items'],
        message: 'Compatibility sections contain exactly one element',
      }),
    );
    const normalized = normalizePuckDuplicate(previous.data, next.data, action)!;
    const sections = normalized.data.content.map(dataToSection);
    expect(sections).toHaveLength(2);
    expect(sections.every((section) => SectionBlockSchema.safeParse(section).success)).toBe(true);
    expect(sections[0]).toEqual(original);
    expect(withoutIds(sections[1])).toEqual(withoutIds(original));
    expect(new Set(ids(sections)).size).toBe(6);
    expect(normalized.selector).toEqual({
      zone: `${normalized.data.content[1].props.id}:content`,
      index: 0,
    });
    // Replay the exact synchronized Puck state and then the states used for undo/redo.
    const synchronized = reduce(next, {
      type: 'set',
      state: { data: normalized.data, ui: { ...next.ui, itemSelector: normalized.selector } },
      recordHistory: true,
    });
    expect(synchronized.data.content.map(dataToSection)).toEqual(sections);
    const undone = reduce(synchronized, { type: 'set', state: previous });
    expect(undone.data.content.map(dataToSection)).toEqual([original]);
    const redone = reduce(undone, { type: 'set', state: synchronized });
    expect(redone.data.content.map(dataToSection)).toEqual(sections);
  });
  it('rekeys copied root sections and preserves linked media references', () => {
    const original = eldership();
    if (original.items[0].element.type !== 'cards') throw new Error('fixture');
    original.items[0].element.items[0].mediaId = crypto.randomUUID();
    const { next, previous, action } = duplicateWithPuck(original, false);
    const raw = next.data.content.map(dataToSection);
    expect(raw[1].items[0].element.id).toBe(original.items[0].element.id);
    const sections = normalizePuckDuplicate(previous.data, next.data, action)!.data.content.map(
      dataToSection,
    );
    expect(sections[0]).toEqual(original);
    expect(withoutIds(sections[1])).toEqual(withoutIds(original));
    expect(new Set(ids(sections)).size).toBe(6);
  });
  it.each(['flow', 'grid'] as const)(
    'retains ordinary nested %s duplication within its own section',
    (layout) => {
      const original = eldership();
      original.layout = layout;
      original.columns = layout === 'grid' ? 12 : 1;
      const { next, previous, action } = duplicateWithPuck(original, true);
      const result = normalizePuckDuplicate(previous.data, next.data, action)!;
      const sections = result.data.content.map(dataToSection);
      expect(sections).toHaveLength(1);
      expect(sections[0].items).toHaveLength(2);
      expect(sections[0].items[0].element.id).toBe(original.items[0].element.id);
      expect(sections[0].items[1].element.id).not.toBe(original.items[0].element.id);
      expect(SectionBlockSchema.safeParse(sections[0]).success).toBe(true);
    },
  );
  it('keeps direct StructurePanel clone valid, even at the section name limit', () => {
    const original = eldership();
    original.name = 'E'.repeat(80);
    const copy = duplicateSection(original);
    expect(SectionBlockSchema.safeParse(copy).success).toBe(true);
    expect(copy.name).toHaveLength(80);
    expect(copy.name).toMatch(/ copy$/);
    expect(new Set(ids([original, copy])).size).toBe(6);
    expect(withoutIds({ ...copy, name: original.name })).toEqual(withoutIds(original));
  });
});
