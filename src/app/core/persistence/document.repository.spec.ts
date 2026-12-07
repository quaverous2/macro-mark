import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupDocument } from './backup-document';
import { DocumentRepository, LocalChangesDuringSyncError } from './document.repository';
import { database, MacroMarkDatabase } from './macro-mark.database';
import { recordLocalMutation, StorageSettings } from './storage-settings.repository';

const initial: StorageSettings = {
  id: 'storage',
  provider: 'server',
  hasPendingChanges: false,
  changeSequence: 0,
  serverRevision: '"one"',
  updatedAt: new Date(),
};
const document: BackupDocument = { schemaVersion: 1, foods: [], history: [] };

describe('document transactions and pending uploads', () => {
  const repository = new DocumentRepository();
  beforeEach(async () => {
    await database.delete();
    await database.open();
    await database.storageSettings.put(initial);
  });
  afterEach(async () => {
    await database.delete();
  });

  it('records pending changes durably in the mutation transaction', async () => {
    await database.transaction('rw', database.storageSettings, async () => {
      await recordLocalMutation(database.storageSettings);
    });
    database.close();
    await database.open();
    expect(await database.storageSettings.get('storage')).toMatchObject({
      hasPendingChanges: true,
      changeSequence: 1,
    });
  });

  it('retains edits made while an older snapshot is being uploaded', async () => {
    await recordLocalMutation(database.storageSettings);
    const snapshot = await repository.snapshot();
    await recordLocalMutation(database.storageSettings);
    await repository.acknowledge(snapshot.settings!, '"two"');
    expect(await database.storageSettings.get('storage')).toMatchObject({
      hasPendingChanges: true,
      changeSequence: 2,
      serverRevision: '"two"',
    });
    const latest = await repository.snapshot();
    await repository.acknowledge(latest.settings!, '"three"');
    expect(await database.storageSettings.get('storage')).toMatchObject({
      hasPendingChanges: false,
      serverRevision: '"three"',
    });
  });

  it('does not overwrite an edit made while downloading remote data', async () => {
    await recordLocalMutation(database.storageSettings);
    await expect(repository.replace(document, initial, 0)).rejects.toBeInstanceOf(
      LocalChangesDuringSyncError,
    );
    expect((await database.storageSettings.get('storage'))?.changeSequence).toBe(1);
  });

  it('rolls back the data and pending marker together on a failed transaction', async () => {
    await expect(
      database.transaction('rw', database.storageSettings, async () => {
        await recordLocalMutation(database.storageSettings);
        throw new Error('Simulated failure');
      }),
    ).rejects.toThrow('Simulated failure');
    expect(await database.storageSettings.get('storage')).toMatchObject({
      hasPendingChanges: false,
      changeSequence: 0,
    });
  });
});

describe('database version 4 migration', () => {
  it('preserves v3 records and adds the durable change sequence', async () => {
    const name = `migration-${crypto.randomUUID()}`;
    const old = new Dexie(name);
    old
      .version(3)
      .stores({
        foods: '&id, &normalizedName, createdAt, updatedAt',
        dailyLogs: '&date, updatedAt',
        storageSettings: '&id, provider, updatedAt',
      });
    await old
      .table('storageSettings')
      .put({
        id: 'storage',
        provider: 'file',
        fileName: 'backup.json',
        hasPendingChanges: true,
        updatedAt: new Date(),
      });
    old.close();
    const migrated = new MacroMarkDatabase(name);
    await migrated.open();
    expect(await migrated.storageSettings.get('storage')).toMatchObject({
      provider: 'file',
      fileName: 'backup.json',
      hasPendingChanges: true,
      changeSequence: 0,
    });
    await migrated.delete();
  });
});
