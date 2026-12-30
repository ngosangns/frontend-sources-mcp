import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../bin/frontend-sources-mcp.mjs', import.meta.url));
let dir: string;
let client: Client;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = result.content[0]!.text;
  return { error: result.isError, text, data: result.isError ? undefined : JSON.parse(text) };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fsm-mcp-'));
  // One source without a URL: updating it needs no network.
  writeFileSync(join(dir, 'sources.json'), JSON.stringify([{ id: 'offline-source', name: 'Offline source', kind: 'tool', group: 'test', adapter: 'page', note: 'Không tải được' }]));
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [cli],
    env: { ...(process.env as Record<string, string>), FRONTEND_SOURCES_DATA_DIR: join(dir, 'data'), FRONTEND_SOURCES_FILE: join(dir, 'sources.json') },
  }));
  // The first call waits for the search database to be built.
  await call('status');
}, 60_000);

afterAll(async () => {
  await client?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('MCP server over stdio', () => {
  it('lists five tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['get', 'list_sources', 'search', 'status', 'update']);
  });

  it('search: short records, a limit and a next page', async () => {
    const { data, text } = await call('search', { text: 'button', limit: 5 });
    expect(data.results).toHaveLength(5);
    expect(data.nextOffset).toBe(5);
    expect(text.length).toBeLessThan(5000);
  });

  it('accepts query or text, and refuses arguments it does not know', async () => {
    const byQuery = (await call('search', { query: 'kobalte', limit: 1 })).data;
    expect(byQuery).toEqual((await call('search', { text: 'kobalte', limit: 1 })).data);
    expect((await call('search', { query: 'bảng dữ liệu' })).data.total).toBeGreaterThan(10);
    for (const [name, args] of [['search', { q: 'button' }], ['get', { id: 'kobalte', full: true }], ['status', { verbose: true }], ['list_sources', { query: 'x' }], ['update', { sources: 'x' }]] as const) {
      const out = await call(name, args);
      expect(out.error, name).toBe(true);
      expect(out.text).toContain('unknown argument');
    }
  });

  it('search: query syntax, filters, facets and a clear error for a mistake', async () => {
    const { data } = await call('search', { query: '"data table" -dep:framer-motion', framework: ['react', '-vue'], facets: true, limit: 3 });
    expect(data.results.length).toBeGreaterThan(0);
    expect(data.facets.kind).toBeDefined();
    expect(data.semantic).toMatch(/meaning search is off/);
    const bad = await call('search', { query: '(table' });
    expect(bad).toMatchObject({ error: true, text: 'Bad query: missing ")"' });
    expect((await call('search', { similar: 'kobalte', limit: 3 })).data.results).toHaveLength(3);
  });

  it('get: several records at once', async () => {
    const { data } = await call('get', { ids: ['kobalte', 'no/such', 'corvu'] });
    expect(data.records.map((r: { id: string }) => r.id)).toEqual(['kobalte', 'corvu']);
    expect(data.missing).toEqual(['no/such']);
    expect((await call('get', {})).error).toBe(true);
    expect((await call('get', { id: 'kobalte', ids: ['corvu'] })).error).toBe(true);
  });

  it('get: the full record, or a helpful error', async () => {
    const { data } = await call('get', { id: 'kobalte' });
    expect(data).toMatchObject({ id: 'kobalte', provenance: { job: 'source:kobalte' } });
    expect((await call('get', { id: 'no/such' })).error).toBe(true);
  });

  it('list_sources and status', async () => {
    const list = (await call('list_sources', { limit: 3 })).data;
    expect(list.total).toBe(604);
    expect(list.facets.kind.component).toBeGreaterThan(100);
    const state = (await call('status', { limit: 2 })).data;
    expect(state.records).toBeGreaterThan(434);
    expect(state.sources.total).toBe(604);
  });

  it('update: runs, reports, and the server then serves the new data', async () => {
    expect((await call('update', { source: 'nope' })).error).toBe(true);
    let { data } = await call('update', { source: 'offline-source' });
    // On a busy machine the update outlasts the call; status follows it.
    while (data.update.state === 'running') {
      await new Promise((r) => setTimeout(r, 500));
      data = (await call('status')).data;
    }
    expect(data.update).toMatchObject({ state: 'done', report: { added: 1, failed: 1 } });
    expect((await call('get', { id: 'offline-source' })).data).toMatchObject({ status: 'error', statusReason: 'no URL in the catalog' });
    expect((await call('status')).data.update.state).toBe('done');
  }, 120_000);
});

describe('what providers also have', () => {
  it('get lists it once per provider beside the records, search only when asked', async () => {
    const one = (await call('get', { id: 'hextaui' })).data;
    expect(one.offers).toBeUndefined();
    expect(one.providers.hextaui.map((o: { type: string }) => o.type)).toContain('mcp');
    // The answer stays small: at most about 200 tokens for a provider.
    expect(JSON.stringify(one.providers.hextaui).length).toBeLessThan(900);
    expect((await call('search', { query: 'button', limit: 5 })).data.providers).toBeUndefined();
    const filtered = (await call('search', { offer: 'mcp', kind: 'library', limit: 5 })).data;
    expect(filtered.results).toHaveLength(5);
    expect(Object.values(filtered.providers as Record<string, { type: string }[]>).flat().every((o) => o.type === 'mcp')).toBe(true);
    expect(await call('search', { offer: 'server' })).toMatchObject({ error: true, text: expect.stringContaining('unknown offer') });
  });

  it('kinds motion and graphic, and tools by job', async () => {
    expect((await call('search', { kind: 'motion', query: 'accordion', limit: 3 })).data.results[0].source).toMatch(/motion-ui|transitions-dev/);
    expect((await call('search', { kind: 'graphic' })).data.results.map((r: { id: string }) => r.id)).toContain('undraw');
    expect((await call('search', { does: 'palette' })).data.results.map((r: { id: string }) => r.id)).toContain('tweakcn');
  });
});
