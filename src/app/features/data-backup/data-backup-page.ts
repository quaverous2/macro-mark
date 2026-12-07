import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import {
  BackupDocument,
  formatBackupError,
  parseBackupDocument,
} from '../../core/persistence/backup-document';
import { FilePickerWindow, LocalFileHandle } from '../../core/persistence/file-system-access';
import {
  LocalFileProvider,
  supportsLocalFileProvider,
} from '../../core/persistence/local-file.provider';
import { PersistenceSyncService } from '../../core/persistence/persistence-sync.service';

interface PendingImport {
  name: string;
  document: BackupDocument;
  fileHandle?: LocalFileHandle;
}

@Component({
  selector: 'app-data-backup-page',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './data-backup-page.html',
  styleUrl: './data-backup-page.scss',
})
export class DataBackupPage {
  readonly isSetup = input(false);
  readonly pendingImport = signal<PendingImport | undefined>(undefined);
  readonly conflictDecision = signal<'server' | 'device' | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly isBusy = signal(false);
  readonly supportsLocalFiles = supportsLocalFileProvider();

  constructor(protected readonly persistenceSyncService: PersistenceSyncService) {}

  protected async useThisDeviceOnly(): Promise<void> {
    await this.run(() => this.persistenceSyncService.useThisDeviceOnly());
  }

  protected async exportBackup(): Promise<void> {
    await this.run(async () => {
      const document = await this.persistenceSyncService.exportDocument();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' }),
      );
      const anchor = window.document.createElement('a');
      anchor.href = url;
      anchor.download = `macro-mark-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  protected async selectBackup(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await this.run(async () => {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a JSON backup smaller than 10 MB.');
      this.pendingImport.set({
        name: file.name,
        document: parseBackupDocument(JSON.parse(await file.text())),
      });
    });
  }

  protected async createLocalFile(): Promise<void> {
    await this.run(async () => {
      const fileHandle = await filePickerWindow().showSaveFilePicker({
        suggestedName: 'macro-mark-backup.json',
        types: [{ description: 'JSON backup', accept: { 'application/json': ['.json'] } }],
      });
      await this.persistenceSyncService.replaceFileWithLocalData(fileHandle);
    });
  }

  protected async selectExistingLocalFile(): Promise<void> {
    await this.run(async () => {
      const [fileHandle] = await filePickerWindow().showOpenFilePicker({
        multiple: false,
        types: [{ description: 'JSON backup', accept: { 'application/json': ['.json'] } }],
      });
      const document = await new LocalFileProvider(fileHandle).read();
      this.pendingImport.set({ name: fileHandle.name, fileHandle, document });
    });
  }

  protected async confirmImport(): Promise<void> {
    const pending = this.pendingImport();
    if (!pending) return;
    await this.run(async () => {
      if (pending.fileHandle)
        await this.persistenceSyncService.useFileData(pending.fileHandle, pending.document);
      else await this.persistenceSyncService.restoreDocument(pending.document);
      this.pendingImport.set(undefined);
    });
  }

  protected async replaceFileWithDeviceData(): Promise<void> {
    const fileHandle = this.pendingImport()?.fileHandle;
    if (!fileHandle) return;
    await this.run(async () => {
      await this.persistenceSyncService.replaceFileWithLocalData(fileHandle);
      this.pendingImport.set(undefined);
    });
  }

  protected async confirmConflict(): Promise<void> {
    const decision = this.conflictDecision();
    if (!decision) return;
    await this.run(async () => {
      await this.persistenceSyncService.resolveConflict(decision === 'server');
      this.conflictDecision.set(null);
    });
  }

  protected async reconnectFile(): Promise<void> {
    await this.run(() => this.persistenceSyncService.reconnectFile());
  }
  protected async retry(): Promise<void> {
    await this.run(() => this.persistenceSyncService.retry());
  }

  private async run(operation: () => Promise<void>): Promise<void> {
    this.isBusy.set(true);
    this.actionError.set(null);
    try {
      await operation();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        this.actionError.set(formatBackupError(error));
    } finally {
      this.isBusy.set(false);
    }
  }
}

function filePickerWindow(): FilePickerWindow {
  return window as unknown as FilePickerWindow;
}
