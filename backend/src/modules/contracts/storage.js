import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { env } from '../../config/env.js';

const root = path.resolve(env.PRIVATE_STORAGE_PATH);

function safePath(storageKey) {
  if (!/^[a-f0-9-]{36}$/.test(storageKey)) throw new Error('Invalid storage key');
  const resolved = path.resolve(root, storageKey);
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Invalid storage path');
  return resolved;
}

export function createStorageKey() { return randomUUID(); }

export async function writePrivateFile(storageKey, buffer) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const destination = safePath(storageKey);
  await pipeline(ReadableFromBuffer(buffer), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  return createHash('sha256').update(buffer).digest('hex');
}

function ReadableFromBuffer(buffer) {
  return (async function* streamBuffer() { yield buffer; })();
}

export function readPrivateFile(storageKey) {
  return createReadStream(safePath(storageKey));
}

export async function removePrivateFile(storageKey) {
  await rm(safePath(storageKey), { force: true });
}