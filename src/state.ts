import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Kind } from './types.js';
import type { Report } from './merge.js';

export interface Selector { source?: string; kind?: Kind }

export interface UpdateState {
  pid: number;
  selector: Selector;
  startedAt: string;
  finishedAt?: string;
  done: number;
  total: number;
  /** Item pages looked at for pictures. */
  pages?: { done: number; total: number };
  /** Providers asked for a docs feed. */
  docs?: { done: number; total: number };
  /** Records given vectors for meaning search, and why that failed if it did. */
  embedding?: { done: number; total: number };
  embedError?: string;
  error?: string;
  report?: { docs?: { checked: number; found: number; gone: string[] }; added: number; changed: number; removed: number; failed: number; embedded?: number; records: number; requests: number; seconds: number; examples: Report };
}

export function readState(dir: string): UpdateState | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'update-state.json'), 'utf8'));
  } catch {
    return undefined;
  }
}
