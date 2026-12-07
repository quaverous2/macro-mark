import { Injectable } from '@angular/core';
import { BackupDocument, parseBackupDocument } from './backup-document';
import { database } from './macro-mark.database';
import { StorageSettings } from './storage-settings.repository';

export class LocalChangesDuringSyncError extends Error {}

@Injectable({ providedIn: 'root' })
export class DocumentRepository {
  async snapshot(): Promise<{ document: BackupDocument; settings: StorageSettings | undefined }> {
    return database.transaction(
      'r',
      database.foods,
      database.dailyLogs,
      database.storageSettings,
      async () => {
        const date = new Date();
        const todayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        const foods = await database.foods.toArray();
        const logs = await database.dailyLogs.toArray();
        const today = logs.find((log) => log.date === todayKey);
        return {
          document: parseBackupDocument({
            schemaVersion: 1,
            foods,
            ...(today ? { today } : {}),
            history: logs.filter((log) => log.date !== todayKey),
          }),
          settings: await database.storageSettings.get('storage'),
        };
      },
    );
  }

  async replace(
    document: BackupDocument,
    settings: StorageSettings,
    expectedSequence?: number,
  ): Promise<void> {
    const validated = parseBackupDocument(document);
    await database.transaction(
      'rw',
      database.foods,
      database.dailyLogs,
      database.storageSettings,
      async () => {
        const current = await database.storageSettings.get('storage');
        if (expectedSequence !== undefined && (current?.changeSequence ?? 0) !== expectedSequence)
          throw new LocalChangesDuringSyncError();
        await database.foods.clear();
        await database.dailyLogs.clear();
        await database.foods.bulkPut(validated.foods);
        await database.dailyLogs.bulkPut([
          ...validated.history,
          ...(validated.today ? [validated.today] : []),
        ]);
        await database.storageSettings.put(settings);
      },
    );
  }

  async acknowledge(snapshot: StorageSettings, serverRevision?: string): Promise<StorageSettings> {
    return database.transaction('rw', database.storageSettings, async () => {
      const current = await database.storageSettings.get('storage');
      if (current === undefined || current.provider !== snapshot.provider)
        throw new LocalChangesDuringSyncError();
      const unchanged = (current.changeSequence ?? 0) === (snapshot.changeSequence ?? 0);
      const next = {
        ...current,
        ...(serverRevision ? { serverRevision } : {}),
        hasPendingChanges: !unchanged,
        pendingRestore: unchanged ? false : current.pendingRestore,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      };
      await database.storageSettings.put(next);
      return next;
    });
  }
}
