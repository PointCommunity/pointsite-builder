import type { ComponentData, Data, PuckAction } from '@puckeditor/core';
import { SiteElementSchema } from '../../site-kit/schema';
import { duplicateElement } from '../../site-kit/duplicate-section';
import type { SectionSettings } from './SectionInspector';

const rootZone = 'root:default-zone';

type DuplicateAction = Extract<PuckAction, { type: 'duplicate' }>;
type Selector = { zone: string; index: number };

function children(item: ComponentData): ComponentData[] | undefined {
  return Array.isArray(item.props.content) ? (item.props.content as ComponentData[]) : undefined;
}

/** Puck re-keys its component ID, but its custom block prop retains the original element ID. */
function rekeyElement(item: ComponentData): ComponentData {
  const block = SiteElementSchema.safeParse(item.props.block);
  return block.success
    ? { ...item, props: { ...item.props, block: duplicateElement(block.data) } }
    : item;
}

/**
 * A migrated compatibility wrapper represents one legacy element. Its Duplicate
 * action must copy that entire section, not insert a second child into a wrapper
 * whose schema and renderer require exactly one. Preserve all ordinary Puck
 * duplicate behavior; only create a sibling wrapper in this precise case.
 */
export function normalizePuckDuplicate(
  previous: Data,
  next: Data,
  action: DuplicateAction,
): { data: Data; selector: Selector } | null {
  const insertedIndex = action.sourceIndex + 1;
  const content = [...next.content];
  if (action.sourceZone === rootZone) {
    const duplicate = content[insertedIndex];
    if (!duplicate || content.length !== previous.content.length + 1) return null;
    const nested = children(duplicate);
    content[insertedIndex] = nested
      ? { ...duplicate, props: { ...duplicate.props, content: nested.map(rekeyElement) } }
      : rekeyElement(duplicate);
    return { data: { ...next, content }, selector: { zone: rootZone, index: insertedIndex } };
  }

  const parentIndex = content.findIndex((item) => `${item.props.id}:content` === action.sourceZone);
  const parent = content[parentIndex];
  const oldParent = previous.content.find((item) => item.props.id === parent?.props.id);
  const before = oldParent && children(oldParent);
  const after = parent && children(parent);
  if (!parent || !oldParent || !before || !after || after.length !== before.length + 1) return null;
  const copiedPlacement = after[insertedIndex];
  if (!copiedPlacement) return null;
  const duplicate = rekeyElement(copiedPlacement);
  const settings = oldParent.props.settings as SectionSettings | undefined;
  if (settings?.layout === 'compatibility' && before.length === 1 && action.sourceIndex === 0) {
    const duplicateId = crypto.randomUUID();
    content[parentIndex] = {
      ...parent,
      props: { ...parent.props, content: [after[0]] },
    };
    const copy: ComponentData = {
      ...parent,
      props: { ...parent.props, id: duplicateId, content: [duplicate] },
    };
    content.splice(parentIndex + 1, 0, copy);
    return { data: { ...next, content }, selector: { zone: `${duplicateId}:content`, index: 0 } };
  }

  const items = [...after];
  items[insertedIndex] = duplicate;
  content[parentIndex] = { ...parent, props: { ...parent.props, content: items } };
  return {
    data: { ...next, content },
    selector: { zone: action.sourceZone, index: insertedIndex },
  };
}
