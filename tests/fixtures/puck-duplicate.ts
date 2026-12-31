import { createReducer } from '@puckeditor/core/internal';
import type { Data, PuckAction } from '@puckeditor/core';
import { sectionToData } from '../../src/client/editor/puck-document';
import { createCompatibilitySection } from '../../src/site-kit/migrations';
import type { SectionBlock } from '../../src/site-kit/types';

export const rootZone = 'root:default-zone';
export function eldership(): SectionBlock {
  const section = createCompatibilitySection({
    id: crypto.randomUUID(),
    type: 'cards',
    heading: 'Eldership',
    columns: 2,
    items: [{ title: 'Synthetic elder', body: 'Synthetic leadership copy' }],
  });
  return { ...section, name: 'Eldership' };
}
export function duplicateWithPuck(section: SectionBlock, nested: boolean) {
  const data: Data = { root: { props: {} }, content: [sectionToData(section)] };
  const config = {
    components: {
      Section: { fields: { settings: { type: 'custom' }, content: { type: 'slot' } } },
      cards: { fields: { block: { type: 'custom' } } },
    },
    root: { fields: {} },
  };
  const reduce = createReducer({ appStore: { config } as never });
  const previous = reduce({ data, ui: {}, indexes: { nodes: {}, zones: {} } } as never, {
    type: 'setData',
    data,
  });
  const action: Extract<PuckAction, { type: 'duplicate' }> = {
    type: 'duplicate',
    sourceIndex: 0,
    sourceZone: nested ? `${section.id}:content` : rootZone,
  };
  const next = reduce(previous, action);
  return { data, next, action, previous, reduce };
}
