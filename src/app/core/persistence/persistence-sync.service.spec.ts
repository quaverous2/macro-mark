import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupDocument } from './backup-document';
import { DocumentRepository } from './document.repository';
import { PersistenceSyncService } from './persistence-sync.service';
import { ServerConflictError, ServerProvider } from './server.provider';
import { StorageSettings, StorageSettingsRepository } from './storage-settings.repository';

const document: BackupDocument = { schemaVersion: 1, foods: [], history: [] };
const settings: StorageSettings = {
  id: 'storage',
  provider: 'server',
  serverRevision: '"old"',
  hasPendingChanges: true,
  changeSequence: 1,
  updatedAt: new Date(),
};

describe('optional persistence orchestration', () => {
  let service: PersistenceSyncService;
  const documents = { snapshot: vi.fn(), acknowledge: vi.fn(), replace: vi.fn() };
  const server = { read: vi.fn(), write: vi.fn() };
  const repository = { get: vi.fn(), save: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        PersistenceSyncService,
        { provide: DocumentRepository, useValue: documents },
        { provide: ServerProvider, useValue: server },
        { provide: StorageSettingsRepository, useValue: repository },
      ],
    });
    service = TestBed.inject(PersistenceSyncService);
    service.isHosted.set(true);
    service.isInitialized.set(true);
    service.settings.set(settings);
    documents.snapshot.mockResolvedValue({ document, settings });
    documents.acknowledge.mockResolvedValue({ ...settings, hasPendingChanges: false });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  });
  afterEach(() => {
    service.ngOnDestroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retains offline edits without attempting a server write', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await service.retry();
    expect(service.status()).toBe('waiting');
    expect(server.write).not.toHaveBeenCalled();
    expect(documents.acknowledge).not.toHaveBeenCalled();
  });

  it('keeps the local pending copy when a stale revision is rejected', async () => {
    server.write.mockRejectedValue(new ServerConflictError('Newer server data'));
    await service.retry();
    expect(service.status()).toBe('conflict');
    expect(documents.replace).not.toHaveBeenCalled();
    expect(documents.acknowledge).not.toHaveBeenCalled();
  });

  it('keeps saving edits made during an explicit conflict resolution', async () => {
    server.read.mockResolvedValue({ document, revision: '"current"' });
    server.write.mockResolvedValue('"saved"');
    documents.acknowledge.mockResolvedValue({
      ...settings,
      hasPendingChanges: true,
      changeSequence: 2,
      serverRevision: '"saved"',
    });
    await service.resolveConflict(false);
    expect(server.write).toHaveBeenCalledWith(document, '"current"', true);
    expect(service.status()).toBe('waiting');
  });

  it('makes no server API calls when initialized for standalone hosting', async () => {
    repository.get.mockResolvedValue({ ...settings, provider: 'device', hasPendingChanges: false });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"storage":"local"}')));
    await service.initialize();
    expect(service.isHosted()).toBe(false);
    expect(service.status()).toBe('device-only');
    expect(server.read).not.toHaveBeenCalled();
    expect(server.write).not.toHaveBeenCalled();
  });

  it('uploads pending changes before reading an older reconnected local file', async () => {
    const writable = { write: vi.fn(), close: vi.fn() };
    const handle = {
      name: 'backup.json',
      getFile: vi.fn(),
      createWritable: vi.fn().mockResolvedValue(writable),
      queryPermission: vi.fn().mockResolvedValue('granted'),
      requestPermission: vi.fn(),
    };
    const fileSettings: StorageSettings = { ...settings, provider: 'file', fileHandle: handle };
    repository.get.mockResolvedValue(fileSettings);
    documents.snapshot.mockResolvedValue({ document, settings: fileSettings });
    documents.acknowledge.mockResolvedValue({ ...fileSettings, hasPendingChanges: false });
    await service.reconnectFile();
    expect(handle.getFile).not.toHaveBeenCalled();
    expect(writable.write).toHaveBeenCalled();
  });
});
