import { dirname, join } from 'node:path';
import type { ImmichWorker } from 'src/enum.js';

const EMBEDDED_ROOT = '/$bunfs/root';

export const isCompiled = import.meta.dirname.startsWith(EMBEDDED_ROOT);

const sourcePath = isCompiled ? EMBEDDED_ROOT : join(import.meta.dirname, '..');

export const resourcesPath = isCompiled ? dirname(process.execPath) : join(sourcePath, '..');

export const getWorkerFile = (name: ImmichWorker) => join(sourcePath, 'workers', `${name}.js`);
