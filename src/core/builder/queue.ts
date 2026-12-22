import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * One builder per project at a time. Inside a process, jobs chain on a promise. Across
 * processes (two terminals, or the app plus the CLI), a lock file holds the pid of the owner and
 * is reclaimed if that process is gone. Archiving and deleting a loop hold it too (ADR-145).
 */

const chains = new Map<string, Promise<unknown>>();

export function enqueue<T>(projectDir: string, job: () => Promise<T>): Promise<T> {
  const prev = chains.get(projectDir) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => withLock(projectDir, job));
  chains.set(projectDir, next);
  return next;
}

export class ProjectBusy extends Error {}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withLock<T>(projectDir: string, job: () => Promise<T>): Promise<T> {
  const dir = join(projectDir, '.inloop');
  const lock = join(dir, 'builder.lock');
  // Deleted while this waited its turn (ADR-145): making the lock would bring the folder back.
  if (!existsSync(projectDir)) throw new Error('This loop isn’t here any more.');
  mkdirSync(dir, { recursive: true });
  let fd: number;
  try {
    fd = openSync(lock, 'wx');
  } catch {
    const owner = Number(readFileSync(lock, 'utf8'));
    if (owner && alive(owner) && owner !== process.pid) {
      throw new ProjectBusy(`another builder (pid ${owner}) is already working on this project`);
    }
    rmSync(lock, { force: true });
    fd = openSync(lock, 'wx');
  }
  writeSync(fd, String(process.pid));
  closeSync(fd);
  try {
    return await job();
  } finally {
    rmSync(lock, { force: true });
  }
}
