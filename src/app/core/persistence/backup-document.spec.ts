import { describe, expect, it } from 'vitest';
import { parseBackupDocument } from './backup-document';

const document = {
  schemaVersion: 1,
  foods: [
    {
      id: 'af3761f6-97a1-4c61-a7b1-3c58579a91b6',
      name: 'Banana',
      normalizedName: 'banana',
      carbohydratesGramsPer100g: 12.8,
      fatGramsPer100g: 0,
      proteinGramsPer100g: 0.8,
      createdAt: '2026-09-23T00:00:00.000Z',
      updatedAt: '2026-09-23T00:00:00.000Z',
    },
  ],
  history: [],
};

describe('parseBackupDocument', () => {
  it('hydrates JSON dates into the application document', () => {
    expect(parseBackupDocument(document).foods[0].createdAt).toEqual(
      new Date('2026-09-23T00:00:00.000Z'),
    );
  });

  it('rejects unsupported document versions', () => {
    expect(() => parseBackupDocument({ ...document, schemaVersion: 2 })).toThrow();
  });

  it('rejects duplicate food IDs and names instead of dropping records', () => {
    expect(() =>
      parseBackupDocument({ ...document, foods: [document.foods[0], document.foods[0]] }),
    ).toThrow('Duplicate food ID');
    expect(() =>
      parseBackupDocument({
        ...document,
        foods: [
          document.foods[0],
          { ...document.foods[0], id: 'bf3761f6-97a1-4c61-a7b1-3c58579a91b6' },
        ],
      }),
    ).toThrow('Duplicate food name');
  });

  it('rejects impossible calendar dates and duplicate daily log dates', () => {
    const log = { date: '2026-01-01', entries: [], updatedAt: '2026-01-01T00:00:00.000Z' };
    expect(() => parseBackupDocument({ ...document, today: log, history: [log] })).toThrow(
      'Duplicate daily log date',
    );
    expect(() =>
      parseBackupDocument({ ...document, history: [{ ...log, date: '2026-02-30' }] }),
    ).toThrow();
  });

  it('rejects duplicate entry IDs across logs', () => {
    const entry = {
      id: 'bf3761f6-97a1-4c61-a7b1-3c58579a91b6',
      foodId: document.foods[0].id,
      foodName: 'Banana',
      amountGrams: 50,
      carbohydratesGramsPer100g: 12.8,
      fatGramsPer100g: 0,
      proteinGramsPer100g: 0.8,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    };
    const log = { date: '2026-01-01', entries: [entry], updatedAt: '2026-01-01' };
    expect(() =>
      parseBackupDocument({ ...document, history: [log, { ...log, date: '2026-01-02' }] }),
    ).toThrow('Duplicate entry ID');
  });
});
