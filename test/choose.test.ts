import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';

const script = fileURLToPath(new URL('../skills/swap-internal-ui/scripts/choose.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'choose-'));
  mkdirSync(join(dir, 'shots'));
  for (const id of ['now', 'a', 'b']) writeFileSync(join(dir, 'shots', `${id} 1.png`), png);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const option = (id: string, more: object = {}) => ({
  id, name: `Option ${id}`, licence: 'MIT', source: 'https://example.com/', shots: [{ src: `shots/${id} 1.png`, label: 'Desktop' }], ...more,
});
const layout = () => ({ id: 'layout', title: 'Layout', options: [option('now', { current: true, recommended: true }), option('a'), option('b')] });
const set = (id: string, font: string, more: object = {}) => ({ id, name: `Set ${id}`, text: 'fits', choices: { font, layout: 'now' }, shots: [{ src: 'shots/b 1.png', label: 'Desktop' }], ...more });
const twoRows = () => {
  const data = sample();
  data.decisions.push(layout());
  return { ...data, sets: [set('calm', 'a', { recommended: true }), set('dense', 'b')] };
};
const sample = () => ({
  project: 'demo <script>alert(1)</script>', lang: 'en',
  decisions: [{ id: 'font', title: 'Font', options: [option('now', { current: true }), option('a', { recommended: true }), option('b')] }],
});
const save = (data: unknown) => writeFileSync(join(dir, 'options.json'), JSON.stringify(data));
const check = () => spawnSync(process.execPath, [script, dir, '--check'], { encoding: 'utf8' });

test('writes a page with escaped text', () => {
  save(sample());
  expect(check().status).toBe(0);
  const html = readFileSync(join(dir, 'options.html'), 'utf8');
  expect(html).not.toContain('<script>alert(1)');
  expect(html).toContain('shots/now%201.png');
});

test('refuses a page that offers no fair choice', () => {
  const bad = (change: (d: any) => void) => {
    const data = sample();
    change(data.decisions[0]);
    save(data);
    const run = check();
    expect(run.status).toBe(1);
    return run.stderr;
  };
  expect(bad((d) => d.options.pop())).toContain('at least two options');
  expect(bad((d) => delete d.options[0].current)).toContain('current: true');
  expect(bad((d) => delete d.options[1].recommended)).toContain('recommended: true');
  expect(bad((d) => delete d.options[2].licence)).toContain('needs a licence');
  expect(bad((d) => (d.options[2].source = 'javascript:alert(1)'))).toContain('source link');
  expect(bad((d) => (d.options[2].shots[0].label = 'Phone'))).toContain('same labels');
  expect(bad((d) => (d.options[2].shots[0].src = 'shots/none.png'))).toContain('is missing');
  symlinkSync(script, join(dir, 'shots', 'out.png'));
  expect(bad((d) => (d.options[2].shots[0].src = 'shots/out.png'))).toContain('inside the folder');
});

test('asks for sound combinations when there is more than one decision', () => {
  save(twoRows());
  expect(check().stderr).toBe('');
  expect(readFileSync(join(dir, 'options.html'), 'utf8')).toContain('Set dense');
  const bad = (change: (d: any) => void) => {
    const data = twoRows();
    change(data);
    save(data);
    return check().stderr;
  };
  expect(bad((d) => delete d.sets)).toContain('two to four sets');
  expect(bad((d) => delete d.sets[1].choices.layout)).toContain('needs an option for layout');
  expect(bad((d) => (d.sets[1].choices.font = 'a'))).toContain('same as another set');
  expect(bad((d) => (d.sets[1].choices.colour = 'x'))).toContain('unknown decision');
  expect(bad((d) => (d.sets[0].choices.font = 'now'))).toContain('is recommended, but');
  expect(bad((d) => delete d.sets[1].shots)).toContain('needs a picture');
});

test('serves only the page and its pictures, takes one valid answer, then ends', async () => {
  save(twoRows());
  writeFileSync(join(dir, 'choices.json'), 'old');
  const child = spawn(process.execPath, [script, dir, '--port', '0']);
  const ended = once(child, 'exit');
  try {
    let log = '';
    for await (const part of child.stdout) if ((log += part).includes('waiting')) break;
    const page = log.match(/open: (\S+)/)![1]!;
    const { origin, port } = new URL(page);
    expect(existsSync(join(dir, 'choices.json'))).toBe(false);
    expect((await fetch(page)).status).toBe(200);
    expect((await fetch(`${page}shots/a%201.png`)).headers.get('content-type')).toBe('image/png');
    expect((await fetch(`${page}options.json`)).status).toBe(404);
    expect((await fetch(origin)).status).toBe(404);
    const post = (body: unknown, from = origin) =>
      fetch(`${page}submit`, { method: 'POST', headers: { 'content-type': 'application/json', origin: from }, body: JSON.stringify(body) });
    const good = { answers: { font: { choice: 'a', note: 'bolder' }, layout: { choice: 'now' } }, note: 'thanks' };
    expect((await post(good, 'http://evil.example')).status).toBe(403);
    expect((await post({ answers: { font: { choice: 'zzz' } } })).status).toBe(400);
    const foreign = await new Promise((done) => request({ port, host: '127.0.0.1', path: new URL(page).pathname, headers: { host: 'evil.example' } }, (r) => done(r.statusCode)).end());
    expect(foreign).toBe(403);
    expect((await post(good)).status).toBe(200);
    expect((await ended)[0]).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'choices.json'), 'utf8'))).toMatchObject({ note: 'thanks', set: 'calm', decisions: [{ id: 'font', choice: 'a', note: 'bolder' }, { id: 'layout', choice: 'now' }] });
  } finally {
    child.kill();
  }
});
