import { z } from 'zod';
import { DailyLog } from '../domain/daily-log';
import { dailyFoodEntrySchema } from '../domain/daily-log.schema';
import { Food } from '../domain/food';
import { foodSchema } from '../domain/food.schema';

export interface BackupDocument {
  schemaVersion: 1;
  foods: Food[];
  today?: DailyLog;
  history: DailyLog[];
}

const storedFoodSchema = foodSchema.extend({
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});

const storedDailyLogSchema = z.object({
  date: z.iso.date(),
  entries: z.array(
    dailyFoodEntrySchema.extend({
      createdAt: z.coerce.date(),
      updatedAt: z.coerce.date(),
    }),
  ),
  updatedAt: z.coerce.date(),
});

const backupDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    foods: z.array(storedFoodSchema),
    today: storedDailyLogSchema.optional(),
    history: z.array(storedDailyLogSchema),
  })
  .superRefine((document, context) => {
    const unique = (values: string[], path: string, label: string) => {
      const seen = new Set<string>();
      values.forEach((value, index) => {
        if (seen.has(value))
          context.addIssue({
            code: 'custom',
            path: [path, index],
            message: `Duplicate ${label}: ${value}.`,
          });
        seen.add(value);
      });
    };
    unique(
      document.foods.map((food) => food.id),
      'foods',
      'food ID',
    );
    unique(
      document.foods.map((food) => food.normalizedName),
      'foods',
      'food name',
    );
    const logs = [...document.history, ...(document.today ? [document.today] : [])];
    unique(
      logs.map((log) => log.date),
      'history',
      'daily log date',
    );
    unique(
      logs.flatMap((log) => log.entries.map((entry) => entry.id)),
      'history',
      'entry ID',
    );
  });

export function parseBackupDocument(value: unknown): BackupDocument {
  return backupDocumentSchema.parse(value);
}

export function formatBackupError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || 'document'}: ${issue.message}`)
      .join(' ');
  }
  return error instanceof SyntaxError
    ? 'The file is not valid JSON.'
    : error instanceof Error
      ? error.message
      : 'The backup could not be read.';
}
