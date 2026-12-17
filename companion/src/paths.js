import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPANION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = path.resolve(COMPANION_DIR, '..');
export const BIN_DIR = path.join(COMPANION_DIR, 'bin');
export const CLI_PATH = path.join(BIN_DIR, 'mafw.js');

export function home() {
  return process.env.MAFW_HOME || path.join(os.homedir(), '.mafw');
}

export const configFile = () => path.join(home(), 'config.json');
export const tokenFile = () => path.join(home(), 'token');
export const changesDir = () => path.join(home(), 'changes');
export const changeDir = (id) => path.join(changesDir(), id);
export const jobsDir = () => path.join(home(), 'jobs');
export const jobDir = (id) => path.join(jobsDir(), id);

const packageInfo = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'package.json'), 'utf8'));
export const VERSION = packageInfo.version;
export const BUILD_ID = packageInfo.mafwBuild || null;
