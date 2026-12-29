#!/usr/bin/env node
// Lists the UI a project wrote itself: components, layouts, hooks, helpers,
// raw controls, own CSS, icons, fonts, and the UI packages it already has.
// Reads only. Usage: node scan.mjs [project folder] [--json] [--all]
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

const args = process.argv.slice(2);
const root = resolve(args.find((a) => !a.startsWith("--")) ?? ".");
const asJson = args.includes("--json");
const all = args.includes("--all");
const SKIP = /(^|\/)(node_modules|dist|build|out|coverage|target|vendor|\.[^/]+)(\/|$)/;
const CODE = new Set([".tsx", ".jsx", ".ts", ".js", ".mjs", ".vue", ".svelte", ".astro"]);
const STYLE = new Set([".css", ".scss", ".sass", ".less"]);
const FONT = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const TEST = /(\.|\/)(test|tests|spec|stories|story|e2e|__tests__|__mocks__)(\.|\/)|\.d\.ts$/;

function listFiles() {
  try {
    const out = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"],
    });
    return out.toString().split("\0").filter(Boolean);
  } catch {
    const files = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        const rel = relative(root, path).split(sep).join("/");
        if (SKIP.test(rel)) continue;
        if (e.isDirectory()) walk(path);
        else if (e.isFile()) files.push(rel);
      }
    };
    walk(root);
    return files;
  }
}

const listed = [...new Set(listFiles())];
const files = listed.filter((f) => !SKIP.test(f));
const read = (f) => {
  try {
    return statSync(join(root, f)).size > 2_000_000 ? "" : readFileSync(join(root, f), "utf8");
  } catch {
    return "";
  }
};
const code = files.filter((f) => CODE.has(extname(f)) && !TEST.test(f)).map((path) => ({ path, text: read(path) }));

// Who imports whom. Relative paths resolve; an alias such as "@/" or "~/"
// matches by the end of the path, so two files with one ending both count.
const stem = (p) => p.replace(/\.(tsx|jsx|ts|js|mjs|vue|svelte|astro)$/, "").replace(/\/index$/, "");
const byStem = new Map(code.map((f) => [stem(f.path), f.path]));
const endings = new Map();
for (const [s, path] of byStem) {
  const parts = s.split("/");
  for (let i = 0; i < parts.length; i++) {
    const end = parts.slice(i).join("/");
    endings.set(end, [...(endings.get(end) ?? []), path]);
  }
}
const users = new Map();
const packages = new Map();
const add = (map, key, value) => map.set(key, (map.get(key) ?? new Set()).add(value));
for (const { path, text } of code) {
  for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+|require\(\s*)["']([^"']+)["']/g)) {
    const spec = m[1].replace(/\?.*$/, "");
    if (spec.startsWith(".")) {
      const target = byStem.get(stem(join(dirname(path), spec).split(sep).join("/")));
      if (target) add(users, target, path);
    } else {
      const inside = /^(@|~|\$lib|src|#)\//.test(spec) && endings.get(stem(spec.replace(/^[^/]+\//, "")));
      if (inside) for (const target of inside) add(users, target, path);
      else add(packages, spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"), path);
    }
  }
}

const HTML_IN_STRING = /`[^`]*<(div|section|main|nav|button|table|article|header)[\s>]/;
const MARKUP = /<[A-Za-z][\w.:-]*(\s[^<>]*)?\/?>/;
const LAYOUT = /(^|\/)(layouts?|shell|app-?shell|chrome)(\/|$)|(layout|shell|sidebar|navbar|topbar|header|footer|scaffold)$/i;
const PAGE = /(^|\/)(routes?|pages|views|screens)\//i;
const CONTROLS = ["button", "input", "select", "textarea", "dialog", "table", "details", "progress", "svg", "canvas"];
const items = [];
for (const { path, text } of code) {
  const ext = extname(path);
  const name = basename(stem(path));
  const single = [".vue", ".svelte", ".astro"].includes(ext);
  const markup = single || ([".tsx", ".jsx"].includes(ext) && MARKUP.test(text)) || HTML_IN_STRING.test(text);
  let kind;
  if (markup) kind = LAYOUT.test(stem(path)) ? "layout" : PAGE.test(path) ? "page" : "component";
  else if (/^use[A-Z-]/.test(name)) kind = "hook";
  else if (/(^|\/)(utils?|helpers?|lib)(\/|$)/i.test(path)) kind = "helper";
  else continue;
  const raw = {};
  if (markup) {
    for (const tag of CONTROLS) {
      const n = (text.match(new RegExp(`<${tag}[\\s>]`, "g")) ?? []).length;
      if (n) raw[tag] = n;
    }
  }
  const external = [...packages].filter(([, by]) => by.has(path)).map(([p]) => p);
  items.push({ kind, name, path, lines: text.split("\n").length, usedBy: users.get(path)?.size ?? 0, raw, external });
}
items.sort((a, b) => b.usedBy - a.usedBy || b.lines - a.lines);

const styles = files.filter((f) => STYLE.has(extname(f))).map((path) => {
  const text = read(path);
  return { path, lines: text.split("\n").length, classes: new Set(text.match(/\.[A-Za-z][\w-]*(?=[^{}]*\{)/g)).size, keyframes: (text.match(/@keyframes/g) ?? []).length };
}).sort((a, b) => b.lines - a.lines);
const clean = (s) => s.replace(/\s+/g, " ").trim();
const fontNames = new Set();
const fontLinks = new Set();
const looks = [...code.map((f) => f.text), ...styles.map((s) => read(s.path)), ...files.filter((f) => /\.html?$/.test(f)).map(read)];
for (const text of looks) {
  for (const m of text.matchAll(/font-family\s*:\s*([^;}{]{2,160})/g)) {
    if (!/^(inherit|var\(|[^a-zA-Z]*\$)/.test(clean(m[1]))) fontNames.add(clean(m[1]));
  }
  for (const m of text.matchAll(/https:\/\/fonts\.(?:googleapis|bunny)[^\s"'()]+/g)) fontLinks.add(m[0]);
}
const manifests = files.filter((f) => basename(f) === "package.json").map((path) => {
  let pkg = {};
  try { pkg = JSON.parse(read(path)); } catch { /* reported as empty */ }
  return { path, name: pkg.name, dependencies: { ...pkg.dependencies, ...pkg.devDependencies } };
});
const UI = /(ui|radix|kobalte|headless|ariakit|zag|ark|mantine|chakra|heroui|daisy|bootstrap|material|antd|tailwind|motion|gsap|icon|lucide|phosphor|font|chart|d3|table|form|embla|swiper|vaul|sonner|cmdk|dnd|floating|react|solid|vue|svelte|astro|angular|preact)/i;
// What coding agents already have here. Names only: these files can hold keys.
const mcp = listed.filter((f) => /(^|\/)(\.mcp|\.(cursor|vscode|windsurf|gemini)\/(mcp|settings))\.json$/.test(f)).flatMap((path) => {
  try {
    const data = JSON.parse(read(path));
    return Object.keys(data.mcpServers ?? data.servers ?? {}).map((name) => `${name} (${path})`);
  } catch {
    return [];
  }
});
const skills = [...new Set(listed.map((f) => /(?:^|\/)\.(?:agents|claude|cursor|codex)\/skills\/([^/]+)\//.exec(f)?.[1]).filter(Boolean))].sort();
const tokens = files.filter((f) => /(^|[/._-])(design-)?tokens?(\.[\w-]+)*\.(json|css|scss|less|ya?ml)$/i.test(f) || /(^|\/)theme\.css$/.test(f));
const report = {
  root,
  packages: manifests.map((m) => ({ path: m.path, name: m.name, ui: Object.entries(m.dependencies).filter(([n]) => UI.test(n) && !n.startsWith("@types/")).map(([n, v]) => `${n}@${v}`) })).filter((m) => m.ui.length),
  config: files.filter((f) => /(^|\/)(components\.json|tailwind\.config\.\w+|DESIGN\.md|AGENTS\.md|CLAUDE\.md)$/.test(f)),
  tokens,
  agents: { mcp, skills },
  items,
  styles,
  fonts: { files: files.filter((f) => FONT.has(extname(f))), families: [...fontNames], links: [...fontLinks] },
  icons: files.filter((f) => extname(f) === ".svg"),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 1));
} else {
  const cap = (list, n) => (all ? list : list.slice(0, n));
  const more = (list, n) => (!all && list.length > n ? `  ... ${list.length - n} more (--all)\n` : "");
  let out = `project ${root}\n`;
  for (const p of report.packages) out += `package ${p.path}: ${p.ui.join(" ")}\n`;
  if (report.config.length) out += `read first: ${report.config.join(" ")}\n`;
  if (tokens.length) out += `token files: ${tokens.join(" ")}\n`;
  if (mcp.length) out += `MCP servers of the project: ${mcp.join(", ")}\n`;
  if (skills.length) out += `skills of the project: ${skills.join(", ")}\n`;
  for (const kind of ["component", "layout", "page", "hook", "helper"]) {
    const list = items.filter((i) => i.kind === kind);
    if (!list.length) continue;
    out += `\n${kind} (${list.length}): used by, lines, path, own controls, packages\n`;
    for (const i of cap(list, 60)) {
      const raw = Object.entries(i.raw).map(([t, n]) => `${t}:${n}`).join(",");
      out += `  ${i.usedBy}\t${i.lines}\t${i.path}\t${raw || "-"}\t${i.external.join(",") || "-"}\n`;
    }
    out += more(list, 60);
  }
  out += `\nstyles (${styles.length}): lines, classes, keyframes, path\n`;
  for (const s of cap(styles, 30)) out += `  ${s.lines}\t${s.classes}\t${s.keyframes}\t${s.path}\n`;
  out += more(styles, 30);
  out += `\nfonts: ${report.fonts.files.length} files\n`;
  for (const x of [...cap(report.fonts.families, 20), ...report.fonts.links]) out += `  ${x}\n`;
  out += `icons: ${report.icons.length} svg files\n`;
  for (const x of cap(report.icons, 15)) out += `  ${x}\n`;
  out += more(report.icons, 15);
  process.stdout.write(out);
}
