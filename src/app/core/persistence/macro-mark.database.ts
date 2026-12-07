import { InjectionToken } from '@angular/core';
import Dexie, { type EntityTable } from 'dexie';
import { DailyLog } from '../domain/daily-log';
import { Food } from '../domain/food';
import type { StorageSettings } from './storage-settings.repository';

export class MacroMarkDatabase extends Dexie {
  readonly foods!: EntityTable<Food, 'id'>;
  readonly dailyLogs!: EntityTable<DailyLog, 'date'>;
  readonly storageSettings!: EntityTable<StorageSettings, 'id'>;

  constructor(name = 'macro-mark') {
    super(name);

    this.version(1).stores({
      foods: '&id, &normalizedName, createdAt, updatedAt',
    });

    this.version(2)
      .stores({
        foods: '&id, &normalizedName, createdAt, updatedAt',
        dailyLogs: '&date, updatedAt',
      })
      .upgrade(() => undefined);
    this.version(3)
      .stores({
        foods: '&id, &normalizedName, createdAt, updatedAt',
        dailyLogs: '&date, updatedAt',
        storageSettings: '&id, provider, updatedAt',
      })
      .upgrade(() => undefined);

    this.version(4)
      .stores({
        foods: '&id, &normalizedName, createdAt, updatedAt',
        dailyLogs: '&date, updatedAt',
        storageSettings: '&id, provider, updatedAt',
      })
      .upgrade((transaction) =>
        transaction
          .table('storageSettings')
          .toCollection()
          .modify((settings) => {
            settings.changeSequence = 0;
          }),
      );
  }
}

export const database = new MacroMarkDatabase();

export interface FoodDatabase {
  readonly foods: typeof database.foods;
  readonly storageSettings: typeof database.storageSettings;
  transaction: typeof database.transaction;
}

export const FOOD_DATABASE = new InjectionToken<FoodDatabase>('FOOD_DATABASE', {
  providedIn: 'root',
  factory: () => database,
});
