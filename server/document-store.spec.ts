import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupDocument } from '../src/app/core/persistence/backup-document';
import { DocumentConflictError, DocumentStore, HistoryChangedError } from './document-store';

const food = {
  id: 'af3761f6-97a1-4c61-a7b1-3c58579a91b6',
  name: 'Oats',
  normalizedName: 'oats',
  carbohydratesGramsPer100g: 60,
  fatGramsPer100g: 7,
  proteinGramsPer100g: 13,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};
const history = {
  date: '2026-01-01',
  updatedAt: new Date('2026-01-01'),
  entries: [
    {
      id: 'bf3761f6-97a1-4c61-a7b1-3c58579a91b6',
      foodId: food.id,
      foodName: 'Oats',
      amountGrams: 50,
      carbohydratesGramsPer100g: 60,
      fatGramsPer100g: 7,
      proteinGramsPer100g: 13,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    },
  ],
};

describe('single JSON document storage', () => {
  let directory: string;
  let path: string;
  let store: DocumentStore;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'macro-mark-store-'));
    path = join(directory, 'data.json');
    store = new DocumentStore(path);
    await store.initialize();
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('persists validated data and dates across a new server instance', async () => {
    const initial = await store.read();
    const saved = await store.write({ ...initial.document, foods: [food] }, initial.revision);
    const restarted = new DocumentStore(path);
    await restarted.initialize();
    expect(await restarted.read()).toEqual(saved);
    expect(JSON.parse(await readFile(path, 'utf8')).foods[0].name).toBe('Oats');
  });

  it('accepts only one of two writes based on the same revision', async () => {
    const initial = await store.read();
    const results = await Promise.allSettled([
      store.write({ ...initial.document, foods: [food] }, initial.revision),
      store.write(
        { ...initial.document, foods: [{ ...food, name: 'Rice', normalizedName: 'rice' }] },
        initial.revision,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: expect.any(DocumentConflictError),
    });
    expect((await store.read()).document.foods[0].name).toBe('Oats');
  });

  it('rejects invalid documents without changing the saved file', async () => {
    const initial = await store.read();
    await expect(
      store.write({ ...initial.document, foods: [food, food] }, initial.revision),
    ).rejects.toThrow('Duplicate');
    expect(await store.read()).toEqual(initial);
    await expect(
      store.write(
        { ...initial.document, history: [{ ...history, date: '2026-02-30' }] },
        initial.revision,
      ),
    ).rejects.toThrow();
  });

  it('keeps copied history intact when a food is edited or removed', async () => {
    const initial = await store.read();
    const document: BackupDocument = { ...initial.document, foods: [food], history: [history] };
    const saved = await store.write(document, initial.revision);
    const edited = await store.write(
      { ...document, foods: [{ ...food, carbohydratesGramsPer100g: 1 }] },
      saved.revision,
    );
    const removed = await store.write({ ...document, foods: [] }, edited.revision);
    expect(removed.document.history[0].entries[0].carbohydratesGramsPer100g).toBe(60);
    await expect(
      store.write({ ...removed.document, history: [] }, removed.revision),
    ).rejects.toBeInstanceOf(HistoryChangedError);
    await expect(
      store.write(
        {
          ...removed.document,
          history: [{ ...history, entries: [{ ...history.entries[0], amountGrams: 1 }] }],
        },
        removed.revision,
      ),
    ).rejects.toBeInstanceOf(HistoryChangedError);
  });

  it('allows explicitly confirmed restores to replace history', async () => {
    const initial = await store.read();
    const saved = await store.write({ ...initial.document, history: [history] }, initial.revision);
    await store.write(initial.document, saved.revision, true);
    expect((await store.read()).document.history).toEqual([]);
  });

  it('does not silently reset a corrupted existing data file', async () => {
    await writeFile(path, '{bad data');
    await expect(new DocumentStore(path).initialize()).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('{bad data');
  });
});
