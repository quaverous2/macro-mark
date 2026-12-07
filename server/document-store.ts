import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BackupDocument, parseBackupDocument } from '../src/app/core/persistence/backup-document';

export class DocumentConflictError extends Error {}
export class HistoryChangedError extends Error {}

export interface StoredDocument {
  document: BackupDocument;
  revision: string;
}

export class DocumentStore {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  async initialize(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    try {
      await this.read();
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      await writeFile(this.path, serialize({ schemaVersion: 1, foods: [], history: [] }), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    }
  }

  async read(): Promise<StoredDocument> {
    const document = parseBackupDocument(JSON.parse(await readFile(this.path, 'utf8')));
    return { document, revision: revisionOf(document) };
  }

  write(value: unknown, expectedRevision: string, restore = false): Promise<StoredDocument> {
    const operation = this.writes.then(async () => {
      const current = await this.read();
      if (expectedRevision !== current.revision) {
        throw new DocumentConflictError('Another device has saved changes.');
      }
      const document = parseBackupDocument(value);
      if (!restore) assertHistoryUnchanged(current.document, document);
      const temporaryPath = `${this.path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryPath, serialize(document), { mode: 0o600, flush: true });
        await rename(temporaryPath, this.path);
      } finally {
        await unlink(temporaryPath).catch((error: unknown) => {
          if (!isMissingFile(error)) throw error;
        });
      }
      return { document, revision: revisionOf(document) };
    });
    this.writes = operation.catch(() => undefined);
    return operation;
  }
}

export function assertHistoryUnchanged(current: BackupDocument, next: BackupDocument): void {
  const now = new Date();
  const dateKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const nextLogs = new Map(
    [...next.history, ...(next.today ? [next.today] : [])].map((log) => [log.date, log]),
  );
  for (const log of [...current.history, ...(current.today ? [current.today] : [])]) {
    if (log.date >= dateKey) continue;
    const entries = log.entries.filter((entry) => entry.amountGrams > 0);
    if (entries.length === 0) continue;
    const replacement = nextLogs.get(log.date)?.entries.filter((entry) => entry.amountGrams > 0);
    const canonical = (value: typeof entries) =>
      JSON.stringify([...value].sort((a, b) => a.id.localeCompare(b.id)));
    if (replacement === undefined || canonical(entries) !== canonical(replacement)) {
      throw new HistoryChangedError(
        `The saved history for ${log.date} cannot be changed. Use Restore backup to intentionally replace history.`,
      );
    }
  }
}

function revisionOf(document: BackupDocument): string {
  return `"${createHash('sha256').update(serialize(document)).digest('hex')}"`;
}

function serialize(document: BackupDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
