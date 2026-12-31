// @vitest-environment node

import type { SiteDocument } from '../../src/site-kit/types';
import { ActionAutosaveController } from '../../src/client/editor/action-autosave';
import { api } from '../../src/client/api';
import {
  PendingJournalSchema,
  type PendingJournalState,
} from '../../src/client/editor/pending-journal';
import { createApp } from '../../src/server/index';
import { InMemoryRepository } from '../../src/server/repositories/memory';
import type { Actor } from '../../src/server/auth/roles';
import { defaultSiteDocument } from '../../src/site-kit/default-site';
import { dataToSection } from '../../src/client/editor/puck-document';
import { normalizePuckDuplicate } from '../../src/client/editor/puck-duplicate';
import { SiteDocumentSchema } from '../../src/site-kit/schema';
import { buildCandidate } from '../../src/server/publish/candidate';
import { publicationMediaPaths } from '../../src/site-kit/publication-media';
import { duplicateWithPuck, eldership } from '../fixtures/puck-duplicate';

const origin = 'https://builder.pointatx.org';
const requestHeaders = {
  'content-type': 'application/json',
  origin,
  'sec-fetch-site': 'same-origin',
  'idempotency-key': '0123456789abcdef',
};

async function responseJson<T>(response: Response): Promise<T> {
  const value: unknown = JSON.parse(await response.text());
  return value as T;
}

function appFor(actor: Actor) {
  const repository = new InMemoryRepository();
  return {
    repository,
    app: createApp({
      repository,
      authenticate: () => Promise.resolve(actor),
      environment: 'test',
      version: 'test',
    }),
  };
}

async function checkout(
  app: ReturnType<typeof createApp>,
  draftId: string,
  clientId = 'browser-client-0001',
) {
  const response = await app.request(`${origin}/api/drafts/${draftId}/checkout`, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify({ clientId }),
  });
  expect(response.status).toBe(200);
  return responseJson<{ token: string; expiresAt: string }>(response);
}

describe('draft API', () => {
  it('rejects the exact legacy nested duplicate, then saves and packages its corrected sibling sections', async () => {
    const actor: Actor = { email: 'github:12345', role: 'editor' };
    const { app, repository } = appFor(actor);
    const document = structuredClone(defaultSiteDocument);
    const leadership = document.pages.find((page) => page.route === '/leadership')!;
    const section = eldership();
    leadership.blocks = [section];
    const draft = await repository.createDraft({
      name: 'Synthetic Eldership duplicate',
      document,
      actor: actor.email,
      idempotencyKey: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    });
    const lease = await checkout(app, draft.id);
    const { next, previous, action } = duplicateWithPuck(section, true);
    const invalid = structuredClone(draft.document);
    invalid.pages.find((page) => page.id === leadership.id)!.blocks =
      next.data.content.map(dataToSection);
    const save = (doc: SiteDocument) =>
      app.request(`${origin}/api/drafts/${draft.id}`, {
        method: 'PUT',
        headers: {
          ...requestHeaders,
          'idempotency-key': crypto.randomUUID(),
          'if-match': `"${draft.revision.checksum}"`,
          'x-draft-checkout': lease.token,
          'x-draft-revision': draft.revision.id,
        },
        body: JSON.stringify({
          document: doc,
          action: { category: 'duplicate', context: 'page-content' },
        }),
      });
    const rejected = await save(invalid);
    expect(rejected.status).toBe(422);
    const error = (await rejected.json()) as {
      error: { fieldErrors: { path: string; message: string }[] };
    };
    expect(JSON.stringify(error)).toContain('Compatibility sections contain exactly one element');
    const repaired = structuredClone(draft.document);
    repaired.pages.find((page) => page.id === leadership.id)!.blocks = normalizePuckDuplicate(
      previous.data,
      next.data,
      action,
    )!.data.content.map(dataToSection);
    expect(SiteDocumentSchema.safeParse(repaired).success).toBe(true);
    const saved = await save(repaired);
    expect(saved.status).toBe(200);
    const record = await responseJson<typeof draft>(saved);
    expect(record.revision.sequence).toBe(draft.revision.sequence + 1);
    expect(record.document.pages.find((page) => page.id === leadership.id)!.blocks).toEqual(
      repaired.pages.find((page) => page.id === leadership.id)!.blocks,
    );
    const media = {
      readManyForDraft: (_draftId: string, paths: string[]) =>
        Promise.resolve(
          new Map(
            paths.map((path) => [
              path,
              {
                bytes: Uint8Array.from([1, 2, 3]),
                contentType: 'image/png',
                filename: 'synthetic.png',
              },
            ]),
          ),
        ),
    };
    const candidate = await buildCandidate(record, media as never);
    const candidateDocument = SiteDocumentSchema.parse(JSON.parse(candidate.files[0].content));
    expect(candidateDocument.pages.find((page) => page.id === leadership.id)!.blocks).toEqual(
      repaired.pages.find((page) => page.id === leadership.id)!.blocks,
    );
    expect(publicationMediaPaths(candidateDocument)).toEqual(publicationMediaPaths(repaired));
  });
  it('preserves exact rejected group edits and saves the corrected full draft through the real authenticated API', async () => {
    const actor: Actor = { email: 'github:12345', role: 'editor' };
    const { app, repository } = appFor(actor);
    const document = structuredClone(defaultSiteDocument);
    document.collections.groups = [
      {
        id: '30000000-0000-4000-8000-000000000001',
        name: 'Synthetic neighborhood group',
        description: 'Initial description',
        status: 'active',
      },
    ];
    const draft = await repository.createDraft({
      name: 'Fictional autosave fixture',
      document,
      actor: actor.email,
      idempotencyKey: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    });
    const lease = await checkout(app, draft.id);
    let stored: PendingJournalState | null = null;
    const journal = {
      scope: { actor: actor.email, draftId: draft.id, clientId: 'browser-client-0001' },
      load: () => Promise.resolve(structuredClone(stored)),
      write: (state: PendingJournalState | null) => {
        if (state) expect(PendingJournalSchema.safeParse(state).success).toBe(true);
        stored = structuredClone(state);
        return Promise.resolve();
      },
    };
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      app.request(origin + path, {
        ...init,
        headers: { ...init?.headers, origin, 'sec-fetch-site': 'same-origin' },
      }),
    );
    const controller = new ActionAutosaveController({
      initialDraft: draft,
      journal,
      isOnline: () => true,
      persist: (request) =>
        api.saveDraft(
          draft.id,
          request.expectedChecksum,
          request.document,
          request.action,
          request.idempotencyKey,
          lease.token,
          request.expectedRevisionId,
        ),
    });
    try {
      controller.activate();
      await vi.waitFor(() => expect(controller.snapshot.recovery).toBe('ready'));
      const invalid = structuredClone(draft.document);
      invalid.collections.groups[0].name = '';
      controller.complete(invalid, { category: 'text-edit', context: 'site-settings' });
      await vi.waitFor(() => expect(controller.snapshot.state).toBe('validation'));
      expect(controller.snapshot.fieldErrors[0]?.path).toBe('collections.groups.0.name');
      expect(controller.snapshot.recovery).toBe('protected');
      expect(controller.snapshot.canLeave).toBe(false);
      expect(JSON.parse(controller.recoveryJson()).document).toEqual(invalid);
      const corrected = structuredClone(invalid);
      corrected.collections.groups[0].name = 'Corrected neighborhood group';
      corrected.collections.groups[0].description = 'Keep the full new description';
      controller.complete(corrected, { category: 'text-edit', context: 'site-settings' });
      await vi.waitFor(() => expect(controller.snapshot.canLeave).toBe(true));
      expect(controller.snapshot.state).toBe('saved');
      expect(controller.snapshot.draft.document.collections.groups).toEqual(
        corrected.collections.groups,
      );
      expect(controller.snapshot.draft.revision.sequence).toBe(draft.revision.sequence + 1);
      expect(stored).toBeNull();
      const current = await app.request(origin + '/api/drafts/' + draft.id);
      expect(current.status).toBe(200);
      expect(((await current.json()) as typeof draft).document.collections.groups).toEqual(
        corrected.collections.groups,
      );
    } finally {
      controller.dispose();
      vi.unstubAllGlobals();
    }
  });
  it('previews an exact source for editors without allowing viewers or invalid targets', async () => {
    const repository = new InMemoryRepository();
    let role: Actor['role'] = 'editor';
    const preview = vi.fn().mockResolvedValue({
      sourceCommit: 'a'.repeat(40),
      deploymentId: '123',
      artifactDigest: 'b'.repeat(64),
      candidateChecksum: 'c'.repeat(64),
      capturedAt: 'fixture',
      documentChecksum: 'd'.repeat(64),
    });
    const app = createApp({
      repository,
      authenticate: () => Promise.resolve({ email: 'github:12345', role }),
      environment: 'test',
      version: 'test',
      publicationSourcePreview: preview,
    });
    const source = await app.request(`${origin}/api/draft-sources/staging`);
    expect(source.status).toBe(200);
    expect(await source.json()).toEqual({
      sourceCommit: 'a'.repeat(40),
      deploymentId: '123',
      artifactDigest: 'b'.repeat(64),
      candidateChecksum: 'c'.repeat(64),
    });
    expect(preview).toHaveBeenCalledWith('staging');
    expect((await app.request(`${origin}/api/draft-sources/unknown`)).status).toBe(422);
    role = 'viewer';
    expect((await app.request(`${origin}/api/draft-sources/production`)).status).toBe(403);
    expect(preview).toHaveBeenCalledTimes(1);
  });
  it('reads lightweight persisted publication status without granting mutation authority', async () => {
    const { repository, app } = appFor({ email: 'github:12345', role: 'viewer' });
    const draft = await repository.createDraft({
      name: 'Old season',
      document: defaultSiteDocument,
      actor: 'github:12345',
      idempotencyKey: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    });
    const response = await app.request(`${origin}/api/drafts/${draft.id}/publication`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({
      sourceTarget: 'unknown',
      state: 'unknown',
      displayCount: 0,
    });
  });
  it('identifies the checkout owner to another authenticated collaborator without exposing owned identity', async () => {
    const owner: Actor = { email: 'github:99', githubLogin: 'actual-editor', role: 'editor' };
    const viewer: Actor = { email: 'github:22', githubLogin: 'other-viewer', role: 'editor' };
    const { repository, app: ownerApp } = appFor(owner);
    const viewerApp = createApp({
      repository,
      authenticate: () => Promise.resolve(viewer),
      environment: 'test',
      version: 'test',
    });
    const draft = await repository.createDraft({
      name: 'Collaborator checkout',
      document: defaultSiteDocument,
      actor: owner.email,
      idempotencyKey: 'collaborator-create',
      requestId: 'create',
    });
    const lease = await checkout(ownerApp, draft.id);
    const availability = async (app: ReturnType<typeof createApp>) =>
      responseJson<{ items: { draftId: string; state: string; ownerLogin?: string }[] }>(
        await app.request(`${origin}/api/drafts/checkouts`),
      );
    expect((await availability(viewerApp)).items).toMatchObject([
      { draftId: draft.id, state: 'unavailable', ownerLogin: 'actual-editor' },
    ]);
    expect((await availability(ownerApp)).items).toMatchObject([
      { draftId: draft.id, state: 'owned' },
    ]);
    expect((await availability(ownerApp)).items[0]).not.toHaveProperty('ownerLogin');
    const released = await ownerApp.request(`${origin}/api/drafts/${draft.id}/checkout`, {
      method: 'DELETE',
      headers: { ...requestHeaders, 'x-draft-checkout': lease.token },
      body: JSON.stringify({ clientId: 'browser-client-0001' }),
    });
    expect(released.status).toBe(204);
    expect((await availability(viewerApp)).items).toEqual([
      { draftId: draft.id, state: 'available', expiresAt: null },
    ]);
  });
  it('rejects automatic acquisition or transfer while allowing explicit Open editor', async () => {
    const actor: Actor = { email: 'editor@pointatx.org', role: 'editor' };
    const { app, repository } = appFor(actor);
    const draft = await repository.createDraft({
      name: 'Automatic recovery authority',
      document: defaultSiteDocument,
      actor: actor.email,
      idempotencyKey: 'automatic-create-001',
      requestId: 'create',
    });
    const resume = (clientId: string) =>
      app.request(`${origin}/api/drafts/${draft.id}/checkout`, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({ clientId, resumeOnly: true }),
      });
    expect((await resume('browser-client-0001')).status).toBe(409);
    const first = await checkout(app, draft.id);
    const resumed = await resume('browser-client-0001');
    expect(resumed.status).toBe(200);
    expect(await responseJson<{ expiresAt: string }>(resumed)).toMatchObject({
      expiresAt: first.expiresAt,
    });
    expect((await resume('browser-client-0002')).status).toBe(409);
    await checkout(app, draft.id, 'browser-client-0002');
    expect((await resume('browser-client-0001')).status).toBe(409);
  });

  it('validates and enforces the exact revision header, then replays a saved request', async () => {
    const actor: Actor = { email: 'editor@pointatx.org', role: 'editor' };
    const { app, repository } = appFor(actor);
    const draft = await repository.createDraft({
      name: 'Exact base',
      document: defaultSiteDocument,
      actor: actor.email,
      idempotencyKey: 'header-create-0001',
      requestId: 'create',
    });
    const owned = await checkout(app, draft.id);
    const headers = {
      ...requestHeaders,
      'idempotency-key': 'header-save-00001',
      'if-match': `"${draft.revision.checksum}"`,
      'x-draft-checkout': owned.token,
      'x-draft-revision': draft.revision.id,
    };
    const body = JSON.stringify({
      document: { ...draft.document, site: { ...draft.document.site, shortName: 'Header saved' } },
      action: { category: 'control-change', context: 'site-settings' },
    });
    const save = (revision: string) =>
      app.request(`${origin}/api/drafts/${draft.id}`, {
        method: 'PUT',
        headers: { ...headers, 'x-draft-revision': revision },
        body,
      });
    const missingRevision = new Headers(headers);
    missingRevision.delete('x-draft-revision');
    expect(
      (
        await app.request(`${origin}/api/drafts/${draft.id}`, {
          method: 'PUT',
          headers: missingRevision,
          body,
        })
      ).status,
    ).toBe(428);
    expect(await repository.listRevisions(draft.id)).toHaveLength(1);
    expect((await save('invalid')).status).toBe(422);
    expect((await save(crypto.randomUUID())).status).toBe(412);
    const first = await save(draft.revision.id);
    expect(first.status).toBe(200);
    const repeated = await save(draft.revision.id);
    expect(repeated.status).toBe(200);
    expect(await repeated.text()).toBe(await first.text());
    expect(await repository.listRevisions(draft.id)).toHaveLength(2);
  });
  it('reports unavailable readiness when the authentication role database is down', async () => {
    const app = createApp({
      repository: new InMemoryRepository(),
      authenticate: () => Promise.reject(new Error('private role query')),
      environment: 'test',
      version: 'test',
    });
    expect((await app.request(`${origin}/api/health`)).status).toBe(200);
    const response = await app.request(`${origin}/api/ready`);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ready: false });
  });

  it('reports an expired recovery lease as unavailable without logging a private database error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({
      repository: new InMemoryRepository(),
      authenticate: () => Promise.reject(new Error('WORKSPACE_ACCESS_UNAVAILABLE')),
      environment: 'test',
      version: 'test',
    });
    const response = await app.request(`${origin}/api/drafts`);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ code: 'WORKSPACE_ACCESS_UNAVAILABLE' });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('keeps liveness available while authenticated database readiness fails without leaking provider errors', async () => {
    let available = false;
    const app = createApp({
      repository: new InMemoryRepository(),
      authenticate: () => Promise.resolve({ email: 'viewer@pointatx.org', role: 'viewer' }),
      environment: 'test',
      version: 'test',
      readiness: () => (available ? Promise.resolve() : Promise.reject(new Error('private SQL'))),
    });
    expect((await app.request(`${origin}/api/health`)).status).toBe(200);
    const failed = await app.request(`${origin}/api/ready`);
    expect(failed.status).toBe(503);
    expect(failed.headers.get('Cache-Control')).toBe('no-store');
    await expect(failed.json()).resolves.toEqual({ ready: false });
    available = true;
    const ready = await app.request(`${origin}/api/ready`);
    expect(ready.status).toBe(200);
    await expect(ready.json()).resolves.toEqual({ ready: true });
  });

  it('reports uncached native version and storage compatibility without authenticating', async () => {
    const authenticate = vi.fn().mockRejectedValue(new Error('no browser session'));
    const release = {
      sourceRevision: 'a'.repeat(40),
      sourceClean: true,
      workerVersionId: crypto.randomUUID(),
      storageWriteFormat: 'legacy' as const,
    };
    const app = createApp({
      repository: new InMemoryRepository(),
      authenticate,
      environment: 'production',
      version: 'test',
      release,
    });
    const response = await app.request(`${origin}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      ok: true,
      environment: 'production',
      version: 'test',
      ...release,
      storageReaders: ['legacy', 'compact-v1'],
    });
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('exposes public process health without private state', async () => {
    const { app } = appFor({ email: 'viewer@pointatx.org', role: 'viewer' });
    const response = await app.request(`${origin}/api/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      environment: 'test',
      version: 'test',
    });
  });

  it('allows viewers to list drafts but denies mutations server-side', async () => {
    const { app } = appFor({ email: 'viewer@pointatx.org', role: 'viewer' });
    expect((await app.request(`${origin}/api/drafts`)).status).toBe(200);
    const denied = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ name: 'Denied' }),
    });
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('creates, reads, saves, and idempotently retries a draft', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const createdResponse = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ name: 'Website refresh' }),
    });
    expect(createdResponse.status).toBe(201);
    const created = await responseJson<{
      id: string;
      revision: { checksum: string; id: string };
      document: SiteDocument;
    }>(createdResponse);

    const read = await app.request(`${origin}/api/drafts/${created.id}`);
    expect(read.status).toBe(200);
    const changed = structuredClone(created.document);
    changed.site.shortName = 'Point South Austin';
    const lease = await checkout(app, created.id);
    const saveHeaders = {
      ...requestHeaders,
      'idempotency-key': 'save-website-0001',
      'if-match': `"${created.revision.checksum}"`,
      'x-draft-revision': created.revision.id,
      'x-draft-checkout': lease.token,
    };
    const savedResponse = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: saveHeaders,
      body: JSON.stringify({
        document: changed,
        action: { category: 'text-edit', context: 'site-settings' },
      }),
    });
    expect(savedResponse.status).toBe(200);
    const saved = await responseJson<{ revision: { id: string; checksum: string } }>(savedResponse);

    const retry = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: saveHeaders,
      body: JSON.stringify({
        document: changed,
        action: { category: 'text-edit', context: 'site-settings' },
      }),
    });
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({ revision: { id: saved.revision.id } });
  });

  it('duplicates an existing immutable revision into a new draft', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const sourceResponse = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ name: 'Source' }),
    });
    const source = await responseJson<{ revision: { id: string }; document: SiteDocument }>(
      sourceResponse,
    );
    const duplicateResponse = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: { ...requestHeaders, 'idempotency-key': 'duplicate-draft-01' },
      body: JSON.stringify({ name: 'Duplicate', fromRevisionId: source.revision.id }),
    });
    expect(duplicateResponse.status).toBe(201);
    await expect(duplicateResponse.json()).resolves.toMatchObject({
      name: 'Duplicate',
      document: source.document,
    });
  });

  it('returns precondition failure for a stale save without overwriting', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const createdResponse = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ name: 'Concurrent' }),
    });
    const created = await responseJson<{
      id: string;
      revision: { checksum: string; id: string };
      document: SiteDocument;
    }>(createdResponse);
    const first = structuredClone(created.document);
    first.site.shortName = 'First save';
    const lease = await checkout(app, created.id);
    await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: {
        ...requestHeaders,
        'idempotency-key': 'first-save-00001',
        'if-match': `"${created.revision.checksum}"`,
        'x-draft-revision': created.revision.id,
        'x-draft-checkout': lease.token,
      },
      body: JSON.stringify({
        document: first,
        action: { category: 'text-edit', context: 'page-details' },
      }),
    });

    const stale = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: {
        ...requestHeaders,
        'idempotency-key': 'stale-save-00001',
        'if-match': `"${created.revision.checksum}"`,
        'x-draft-revision': created.revision.id,
        'x-draft-checkout': lease.token,
      },
      body: JSON.stringify({
        document: created.document,
        action: { category: 'undo', context: 'page-content' },
      }),
    });
    expect(stale.status).toBe(412);
    await expect(stale.json()).resolves.toMatchObject({ code: 'REVISION_CONFLICT' });
  });

  it('returns bounded field errors for invalid documents', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const createdResponse = await app.request(`${origin}/api/drafts`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ name: 'Validation' }),
    });
    const created = await responseJson<{
      id: string;
      revision: { checksum: string; id: string };
      document: Record<string, unknown>;
    }>(createdResponse);
    created.document.script = 'unsafe';
    const response = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: {
        ...requestHeaders,
        'idempotency-key': 'invalid-save-0001',
        'if-match': `"${created.revision.checksum}"`,
        'x-draft-revision': created.revision.id,
      },
      body: JSON.stringify({
        document: created.document,
        action: { category: 'text-edit', context: 'page-content' },
      }),
    });
    expect(response.status).toBe(422);
    const error = await responseJson<{ code: string; fieldErrors: unknown }>(response);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(Array.isArray(error.fieldErrors)).toBe(true);
  });

  it('requires finite content-free action attribution for every draft save', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const created = await responseJson<{
      id: string;
      revision: { checksum: string; id: string };
      document: SiteDocument;
    }>(
      await app.request(`${origin}/api/drafts`, {
        method: 'POST',
        headers: { ...requestHeaders, 'idempotency-key': 'create-action-contract' },
        body: JSON.stringify({ name: 'Action contract' }),
      }),
    );
    const changed = structuredClone(created.document);
    changed.site.shortName = 'Action metadata';
    const headers = {
      ...requestHeaders,
      'idempotency-key': 'save-action-contract',
      'if-match': `"${created.revision.checksum}"`,
      'x-draft-revision': created.revision.id,
    };

    const missing = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ document: changed }),
    });
    expect(missing.status).toBe(422);

    const contentBearing = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: { ...headers, 'idempotency-key': 'save-action-invalid' },
      body: JSON.stringify({
        document: changed,
        action: { category: 'changed-heading-to-secret', context: 'page-content' },
      }),
    });
    expect(contentBearing.status).toBe(422);
  });

  it('rejects documents above the canonical D1 safety ceiling before persistence', async () => {
    const { app } = appFor({ email: 'editor@pointatx.org', role: 'editor' });
    const created = await responseJson<{ id: string; revision: { checksum: string; id: string } }>(
      await app.request(`${origin}/api/drafts`, {
        method: 'POST',
        headers: { ...requestHeaders, 'idempotency-key': 'create-size-contract' },
        body: JSON.stringify({ name: 'Size contract' }),
      }),
    );
    const oversized = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: {
        ...requestHeaders,
        'idempotency-key': 'save-size-contract',
        'if-match': `"${created.revision.checksum}"`,
        'x-draft-revision': created.revision.id,
      },
      body: JSON.stringify({
        document: { oversized: 'x'.repeat(1_500_001) },
        action: { category: 'text-edit', context: 'page-content' },
      }),
    });
    expect(oversized.status).toBe(413);
    await expect(oversized.json()).resolves.toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });
  });

  it('atomically denies another user and supersedes an older client for the owner', async () => {
    const repository = new InMemoryRepository();
    let actor: Actor = { email: 'first@pointatx.org', role: 'editor' };
    const app = createApp({
      repository,
      authenticate: () => Promise.resolve(actor),
      environment: 'test',
      version: 'test',
    });
    const created = await responseJson<{
      id: string;
      document: SiteDocument;
      revision: { checksum: string; id: string };
    }>(
      await app.request(`${origin}/api/drafts`, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({ name: 'Lease race' }),
      }),
    );
    const first = await checkout(app, created.id, 'first-browser-0001');
    actor = { email: 'second@pointatx.org', role: 'editor' };
    const denied = await app.request(`${origin}/api/drafts/${created.id}/checkout`, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({ clientId: 'second-browser-001' }),
    });
    expect(denied.status).toBe(409);
    actor = { email: 'first@pointatx.org', role: 'editor' };
    const transferred = await checkout(app, created.id, 'first-browser-0002');
    expect(transferred.token).not.toBe(first.token);
    const staleValidation = await app.request(`${origin}/api/drafts/${created.id}/checkout`, {
      headers: { 'x-draft-checkout': first.token },
    });
    expect(staleValidation.status).toBe(409);
    const currentValidation = await app.request(`${origin}/api/drafts/${created.id}/checkout`, {
      headers: { 'x-draft-checkout': transferred.token },
    });
    expect(currentValidation.status).toBe(200);
    await expect(currentValidation.json()).resolves.toEqual({ active: true });
    const changed = structuredClone(created.document);
    changed.site.shortName = 'Blocked old client';
    const stale = await app.request(`${origin}/api/drafts/${created.id}`, {
      method: 'PUT',
      headers: {
        ...requestHeaders,
        'idempotency-key': 'stale-client-save',
        'if-match': `"${created.revision.checksum}"`,
        'x-draft-revision': created.revision.id,
        'x-draft-checkout': first.token,
      },
      body: JSON.stringify({
        document: changed,
        action: { category: 'text-edit', context: 'site-settings' },
      }),
    });
    expect(stale.status).toBe(409);
  });
});
