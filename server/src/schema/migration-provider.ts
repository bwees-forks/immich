import { FileMigrationProvider, MigrationProvider } from 'kysely/migration';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const migrationProvider: MigrationProvider = new FileMigrationProvider({
  fs: { readdir },
  path: { join },
  import: (filePath) => import(filePath),
  migrationFolder: join(import.meta.dirname, 'migrations'),
});
