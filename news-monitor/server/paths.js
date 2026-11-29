import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.NM_DATA_DIR || path.join(APP_ROOT, 'data'));
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
export const LOG_FILE = path.join(DATA_DIR, 'app.log');
export const DB_FILE = path.join(DATA_DIR, 'monitor.db');
export const SECRET_FILE = path.join(DATA_DIR, '.secrets.json');

for (const d of [DATA_DIR, FILES_DIR, SHOTS_DIR]) fs.mkdirSync(d, { recursive: true });
