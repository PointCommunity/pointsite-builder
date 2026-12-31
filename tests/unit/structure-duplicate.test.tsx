import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../src/client/api';
import { EditorProvider, useEditor } from '../../src/client/editor/EditorProvider';
import { StructurePanel } from '../../src/client/editor/StructurePanel';
import { defaultSiteDocument } from '../../src/site-kit/default-site';
import { SiteDocumentSchema } from '../../src/site-kit/schema';
import type { SiteDocument } from '../../src/site-kit/types';
import type { DraftRecord } from '../../src/server/repositories/contracts';
import { eldership } from '../fixtures/puck-duplicate';

function Harness({ pageId }: { pageId: string }) {
  const { document } = useEditor();
  return (
    <>
      <StructurePanel pageId={pageId} onStructureChange={() => {}} setStatus={() => {}} focus="" />
      <output data-testid="document">{JSON.stringify(document)}</output>
    </>
  );
}

it('clicking the direct StructurePanel Duplicate Eldership creates two valid compatibility sections', async () => {
  const document = structuredClone(defaultSiteDocument);
  const page = document.pages.find((page) => page.route === '/leadership')!;
  const original = eldership();
  page.blocks = [original];
  const id = crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const draft: DraftRecord = {
    id,
    siteId: 'pointsite',
    name: 'Synthetic fixture',
    status: 'active',
    latestRevisionId: revisionId,
    document,
    revision: {
      id: revisionId,
      draftId: id,
      sequence: 1,
      parentRevisionId: null,
      checksum: 'a'.repeat(64),
      document,
      label: null,
      schemaVersion: document.schemaVersion,
      rendererVersion: document.rendererVersion,
      createdBy: 'fixture',
      createdAt: '2026-12-01T00:00:00Z',
      actionCategory: null,
      actionContext: null,
    },
    createdBy: 'fixture',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    deletedAt: null,
  };
  const save = vi.spyOn(api, 'saveDraft').mockResolvedValue(draft);
  try {
    render(
      <EditorProvider initialDraft={draft}>
        <Harness pageId={page.id} />
      </EditorProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Eldership' }));
    const changed = JSON.parse(screen.getByTestId('document').textContent!) as SiteDocument;
    const sections = changed.pages.find((item) => item.id === page.id)!.blocks;
    expect(SiteDocumentSchema.safeParse(changed).success).toBe(true);
    expect(sections).toHaveLength(2);
    expect(sections[0]).toEqual(original);
    expect(sections[1].name).toBe('Eldership copy');
    expect(sections[1].items[0].element.id).not.toBe(original.items[0].element.id);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][2]).toEqual(changed);
  } finally {
    save.mockRestore();
  }
});
