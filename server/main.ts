import { resolve } from 'node:path';
import { createApp } from './app';
import { DocumentStore } from './document-store';

const store = new DocumentStore(resolve(process.env['DATA_FILE'] ?? 'data/macro-mark.json'));
await store.initialize();
const port = Number(process.env['PORT'] ?? 4300);
const app = createApp(store, process.env['STATIC_DIRECTORY'] ?? 'dist/macro-mark/browser');
app.listen(port, process.env['HOST'] ?? '0.0.0.0', () => {
  console.log(`MacroMark listening on port ${port}; server storage enabled.`);
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => app.close(() => process.exit(0)));
}
