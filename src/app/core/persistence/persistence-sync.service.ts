import { Injectable, OnDestroy, computed, signal } from '@angular/core';
import { z } from 'zod';
import { BackupDocument, formatBackupError } from './backup-document';
import { DocumentRepository, LocalChangesDuringSyncError } from './document.repository';
import { LocalFileHandle } from './file-system-access';
import { LocalFileProvider } from './local-file.provider';
import { ServerConflictError, ServerProvider, ServerUnavailableError } from './server.provider';
import { StorageSettings, StorageSettingsRepository } from './storage-settings.repository';

export type SyncStatus =
  'device-only' | 'syncing' | 'synced' | 'waiting' | 'attention' | 'conflict';

@Injectable({ providedIn: 'root' })
export class PersistenceSyncService implements OnDestroy {
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private syncJob: Promise<void> | undefined;
  private readonly refresh = () => {
    if (document.visibilityState === 'visible' && this.isHosted() && this.status() !== 'conflict')
      void this.retry();
  };

  readonly settings = signal<StorageSettings | undefined>(undefined);
  readonly status = signal<SyncStatus>('device-only');
  readonly detail = signal<string | null>(null);
  readonly isInitialized = signal(false);
  readonly isHosted = signal(false);
  readonly dataRevision = signal(0);
  readonly needsSetup = computed(
    () => this.isInitialized() && !this.isHosted() && this.settings() === undefined,
  );
  readonly statusLabel = computed(
    () =>
      ({
        'device-only': 'Saved on this device',
        syncing: 'Saving…',
        synced: this.isHosted() ? 'Saved to server' : 'Saved to file',
        waiting: 'Saved on this device · waiting to upload',
        attention: this.isHosted() ? 'Server save needs attention' : 'Backup needs attention',
        conflict: 'Choose which changes to keep',
      })[this.status()],
  );

  constructor(
    private readonly settingsRepository: StorageSettingsRepository,
    private readonly documents: DocumentRepository,
    private readonly server: ServerProvider,
  ) {}

  async initialize(): Promise<void> {
    try {
      let settings = await this.settingsRepository.get();
      const deployment = await this.deploymentMode();
      this.isHosted.set(
        deployment === 'server' || (deployment === undefined && settings?.provider === 'server'),
      );
      if (this.isHosted() && settings?.provider !== 'server') {
        const snapshot = await this.documents.snapshot();
        const hasData =
          snapshot.document.foods.length > 0 ||
          snapshot.document.history.length > 0 ||
          snapshot.document.today !== undefined;
        settings = await this.settingsRepository.save({
          provider: 'server',
          hasPendingChanges: hasData,
          changeSequence: settings?.changeSequence ?? 0,
        });
      } else if (!this.isHosted() && settings?.provider === 'server') {
        settings = await this.settingsRepository.save({
          provider: 'device',
          hasPendingChanges: false,
          changeSequence: settings.changeSequence ?? 0,
        });
      }
      this.settings.set(settings);
      if (settings?.provider === 'server' || settings?.provider === 'file') await this.retry();
      else this.status.set('device-only');
    } catch (error) {
      this.fail(error);
    } finally {
      this.isInitialized.set(true);
    }
    window.addEventListener('online', this.refresh);
    window.addEventListener('focus', this.refresh);
    document.addEventListener('visibilitychange', this.refresh);
    this.refreshTimer = setInterval(this.refresh, 15_000);
  }

  ngOnDestroy(): void {
    clearTimeout(this.syncTimer);
    clearInterval(this.refreshTimer);
    window.removeEventListener('online', this.refresh);
    window.removeEventListener('focus', this.refresh);
    document.removeEventListener('visibilitychange', this.refresh);
  }

  notifyLocalChange(): void {
    if (!this.isInitialized()) return;
    if (this.settings()?.provider !== 'server' && this.settings()?.provider !== 'file') return;
    if (this.status() !== 'conflict') this.status.set('waiting');
    this.scheduleSync();
  }

  async useThisDeviceOnly(): Promise<void> {
    if (this.isHosted()) return;
    clearTimeout(this.syncTimer);
    this.settings.set(
      await this.settingsRepository.save({ provider: 'device', hasPendingChanges: false }),
    );
    this.status.set('device-only');
    this.detail.set(null);
  }

  async useFileData(fileHandle: LocalFileHandle, document: BackupDocument): Promise<void> {
    if (this.isHosted()) return;
    const settings: StorageSettings = {
      id: 'storage',
      provider: 'file',
      fileHandle,
      fileName: fileHandle.name,
      hasPendingChanges: false,
      changeSequence: (this.settings()?.changeSequence ?? 0) + 1,
      lastSyncedAt: new Date(),
      updatedAt: new Date(),
    };
    await this.documents.replace(document, settings);
    this.settings.set(settings);
    this.dataRevision.update((value) => value + 1);
    this.status.set('synced');
  }

  async replaceFileWithLocalData(fileHandle: LocalFileHandle): Promise<void> {
    if (this.isHosted()) return;
    this.settings.set(
      await this.settingsRepository.save({
        provider: 'file',
        fileHandle,
        fileName: fileHandle.name,
        hasPendingChanges: true,
        changeSequence: this.settings()?.changeSequence ?? 0,
      }),
    );
    await this.retry();
  }

  async reconnectFile(): Promise<void> {
    const settings = await this.settingsRepository.get();
    if (settings?.provider !== 'file' || settings.fileHandle === undefined) return;
    if (!(await new LocalFileProvider(settings.fileHandle).requestReadWritePermission())) {
      this.status.set('attention');
      return;
    }
    // Pending device changes must be written before an older file can be loaded.
    await this.retry();
  }

  async exportDocument(): Promise<BackupDocument> {
    return (await this.documents.snapshot()).document;
  }

  async restoreDocument(document: BackupDocument): Promise<void> {
    const snapshot = await this.documents.snapshot();
    const settings: StorageSettings = {
      ...(snapshot.settings ?? { id: 'storage', provider: 'device' }),
      hasPendingChanges: this.isHosted() || snapshot.settings?.provider === 'file',
      pendingRestore: true,
      changeSequence: (snapshot.settings?.changeSequence ?? 0) + 1,
      updatedAt: new Date(),
    };
    await this.documents.replace(document, settings, snapshot.settings?.changeSequence ?? 0);
    this.settings.set(settings);
    this.dataRevision.update((value) => value + 1);
    this.notifyLocalChange();
  }

  async resolveConflict(useServer: boolean): Promise<void> {
    await this.exclusive(async () => {
      const snapshot = await this.documents.snapshot();
      if (snapshot.settings?.provider !== 'server') return;
      this.status.set('syncing');
      try {
        const remote = await this.server.read();
        if (useServer) {
          const settings = {
            ...snapshot.settings,
            hasPendingChanges: false,
            pendingRestore: false,
            serverRevision: remote.revision,
            changeSequence: (snapshot.settings.changeSequence ?? 0) + 1,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          };
          await this.documents.replace(
            remote.document,
            settings,
            snapshot.settings.changeSequence ?? 0,
          );
          this.settings.set(settings);
          this.dataRevision.update((value) => value + 1);
        } else {
          const revision = await this.server.write(snapshot.document, remote.revision, true);
          this.settings.set(await this.documents.acknowledge(snapshot.settings, revision));
        }
        this.status.set(this.settings()?.hasPendingChanges ? 'waiting' : 'synced');
        if (this.settings()?.hasPendingChanges) this.scheduleSync();
        this.detail.set(null);
      } catch (error) {
        this.fail(error);
      }
    });
  }

  async retry(): Promise<void> {
    if (this.status() === 'conflict') return;
    await this.exclusive(async () => {
      try {
        const snapshot = await this.documents.snapshot();
        const settings = snapshot.settings;
        this.settings.set(settings);
        if (settings?.provider === 'server') {
          if (!navigator.onLine) {
            this.status.set('waiting');
            return;
          }
          this.status.set('syncing');
          if (settings.hasPendingChanges) {
            if (settings.serverRevision === undefined)
              throw new ServerConflictError(
                'This device already has data. Choose whether to use the server copy or upload this device’s copy.',
              );
            const revision = await this.server.write(
              snapshot.document,
              settings.serverRevision,
              settings.pendingRestore,
            );
            this.settings.set(await this.documents.acknowledge(settings, revision));
          } else {
            const remote = await this.server.read();
            if (remote.revision !== settings.serverRevision) {
              const next = {
                ...settings,
                serverRevision: remote.revision,
                lastSyncedAt: new Date(),
                updatedAt: new Date(),
              };
              await this.documents.replace(remote.document, next, settings.changeSequence ?? 0);
              this.settings.set(next);
              this.dataRevision.update((value) => value + 1);
            }
          }
        } else if (settings?.provider === 'file' && settings.fileHandle !== undefined) {
          const provider = new LocalFileProvider(settings.fileHandle);
          if (!(await provider.hasReadWritePermission()))
            throw new Error(
              'Reconnect your backup file to resume saving. Changes remain on this device.',
            );
          this.status.set('syncing');
          if (settings.hasPendingChanges) {
            await provider.write(snapshot.document);
            this.settings.set(await this.documents.acknowledge(settings));
          } else {
            const document = await provider.read();
            const next = { ...settings, lastSyncedAt: new Date(), updatedAt: new Date() };
            await this.documents.replace(document, next, settings.changeSequence ?? 0);
            this.settings.set(next);
            this.dataRevision.update((value) => value + 1);
          }
        } else return;
        this.detail.set(null);
        this.status.set(this.settings()?.hasPendingChanges ? 'waiting' : 'synced');
        if (this.settings()?.hasPendingChanges) this.scheduleSync();
      } catch (error) {
        if (error instanceof LocalChangesDuringSyncError) {
          this.status.set('waiting');
          this.scheduleSync();
        } else this.fail(error);
      }
    });
  }

  private async deploymentMode(): Promise<'local' | 'server' | undefined> {
    if (!navigator.onLine) return undefined;
    try {
      const response = await fetch(new URL('deployment.json', document.baseURI), {
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return undefined;
      return z.object({ storage: z.enum(['local', 'server']) }).parse(await response.json())
        .storage;
    } catch {
      return undefined;
    }
  }

  private async exclusive(operation: () => Promise<void>): Promise<void> {
    if (this.syncJob !== undefined) return this.syncJob;
    const run = async () => {
      if (navigator.locks)
        await navigator.locks.request('macro-mark-persistence', async () => {
          await operation();
        });
      else await operation();
    };
    this.syncJob = run().finally(() => {
      this.syncJob = undefined;
    });
    return this.syncJob;
  }

  private scheduleSync(): void {
    clearTimeout(this.syncTimer);
    if (this.status() !== 'conflict') this.syncTimer = setTimeout(() => void this.retry(), 500);
  }

  private fail(error: unknown): void {
    this.status.set(
      error instanceof ServerConflictError
        ? 'conflict'
        : error instanceof ServerUnavailableError
          ? 'waiting'
          : 'attention',
    );
    this.detail.set(formatBackupError(error));
  }
}
