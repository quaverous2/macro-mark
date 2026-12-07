import { Injectable } from '@angular/core';
import { z } from 'zod';
import { BackupDocument, parseBackupDocument } from './backup-document';

export class ServerConflictError extends Error {}
export class ServerUnavailableError extends Error {}

@Injectable({ providedIn: 'root' })
export class ServerProvider {
  async read(): Promise<{ document: BackupDocument; revision: string }> {
    const response = await this.request({ method: 'GET' });
    return { document: parseBackupDocument(await response.json()), revision: revision(response) };
  }

  async write(
    document: BackupDocument,
    expectedRevision: string,
    restore = false,
  ): Promise<string> {
    const response = await this.request({
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': expectedRevision,
        ...(restore ? { 'X-MacroMark-Restore': 'true' } : {}),
      },
      body: JSON.stringify(document),
    });
    return revision(response);
  }

  private async request(options: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(new URL('api/document', document.baseURI), {
        ...options,
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new ServerUnavailableError(
        'Your server could not be reached. Changes remain on this device and will upload when it is available.',
      );
    }
    if (response.status === 412)
      throw new ServerConflictError('Another device has saved a newer version.');
    if (!response.ok) {
      const body = z
        .object({
          error: z.string(),
          issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
        })
        .safeParse(await response.json().catch(() => undefined));
      throw new Error(
        body.success
          ? [
              body.data.error,
              ...(body.data.issues ?? []).map((issue) => `${issue.path}: ${issue.message}`),
            ].join(' ')
          : 'The server could not be reached. Changes remain on this device.',
      );
    }
    return response;
  }
}

function revision(response: Response): string {
  const value = response.headers.get('ETag');
  if (value === null) throw new Error('The server did not return a document revision.');
  return value;
}
