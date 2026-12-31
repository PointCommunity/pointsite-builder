import type { ComponentData } from '@puckeditor/core';
import { SiteElementSchema } from '../../site-kit/schema';
import { independentGridArea, independentResponsiveValue } from '../../site-kit/grid-layout';
import type { SectionBlock } from '../../site-kit/types';
import type { SectionSettings } from './SectionInspector';
import { documentComponentId } from './puck-grid-data';

export function sectionToData(section: SectionBlock): ComponentData {
  return {
    type: 'Section',
    props: {
      id: section.id,
      settings: {
        name: section.name,
        layout: section.layout,
        position: section.position,
        columns: section.columns,
        gap: section.gap,
        width: section.width,
        surface: section.surface,
        padding: section.padding,
        minRows: section.minRows,
        ...(section.gapPixels === undefined ? {} : { gapPixels: section.gapPixels }),
        ...(section.paddingPixels === undefined ? {} : { paddingPixels: section.paddingPixels }),
        ...(section.border === undefined ? {} : { border: section.border }),
        ...(section.stackAt === undefined ? {} : { stackAt: section.stackAt }),
        ...(section.backgroundMediaId ? { backgroundMediaId: section.backgroundMediaId } : {}),
        backgroundPosition: section.backgroundPosition,
        overlay: section.overlay,
      },
      content: section.items.map((placement) => ({
        type: placement.element.type,
        props: {
          id: placement.id,
          block: placement.element,
          span:
            section.layout === 'grid' ? Math.min(placement.span, section.columns) : placement.span,
          align: placement.align,
          grid: placement.grid,
        },
      })),
    },
  };
}

export function dataToSection(item: ComponentData): SectionBlock {
  const settings = item.props.settings as SectionSettings;
  const content = (item.props.content ?? []) as ComponentData[];
  return {
    id: documentComponentId(item),
    type: 'section',
    ...settings,
    items: content.map((child) => ({
      id: documentComponentId(child),
      span: Number(
        settings.layout === 'flow'
          ? (child.props.span ?? 1)
          : ((child.props.grid as SectionBlock['items'][number]['grid'])?.desktop.columnSpan ??
              child.props.span ??
              12),
      ),
      align: (child.props.align ??
        independentResponsiveValue('stretch')) as SectionBlock['items'][number]['align'],
      grid: (child.props.grid ??
        independentGridArea({
          column: 1,
          row: 1,
          columnSpan: 12,
          rowSpan: 4,
        })) as SectionBlock['items'][number]['grid'],
      element: SiteElementSchema.parse(child.props.block),
    })),
  };
}
