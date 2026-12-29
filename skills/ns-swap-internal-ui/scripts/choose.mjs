#!/usr/bin/env node
// Shows the tried options as a page with pictures and waits for the user's choice.
// Usage: node choose.mjs <folder> [--check] [--hours 12] [--port n]
// Reads <folder>/options.json and its pictures, writes <folder>/options.html and,
// once the user submits, <folder>/choices.json. Exit: 0 chosen, 1 bad input, 2 no answer in time.
// Local only: it listens on 127.0.0.1 and serves only the page and the listed pictures.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif" };
const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const MORE = "more";

const TEXT = {
  en: {
    title: "Choose the new interface", intro: "Each option was tried in the project with its real content. Pick one per row, then submit. Nothing has been changed yet.",
    current: "Now", recommended: "Recommended", more: "None of these: look for others", note: "Note (optional)", general: "Anything else?",
    enlarge: "Enlarge", source: "Source", licence: "Licence", pickAll: "Pick all recommended", submit: "Submit", chosen: "chosen", missing: "Still to choose",
    done: "Sent. You can close this page.", failed: "Could not send. Copy the text below and paste it in the chat.", paste: "Copy the text below and paste it in the chat.",
    sets: "Combinations that go well together", setsText: "Pick one to fill in every row below, then change single rows if you like.", mixed: "Own mix", auto: "Small changes that follow from these choices, made without asking", prev: "Previous option", next: "Next option", close: "Close", select: "Choose this", view: "View",
    extras: "Comes with", paid: "paid", asks: "May I also use these?", asksText: "Made by others and not needed for the change. Nothing is ticked: tick only what you want. Each one is set up in this project only.", reach: "What it can see or do", version: "Version",
  },
  vi: {
    title: "Chọn giao diện mới", intro: "Mỗi phương án đã được thử trong dự án với nội dung thật. Chọn một phương án ở mỗi mục rồi bấm gửi. Chưa có gì bị thay đổi.",
    current: "Hiện tại", recommended: "Đề xuất", more: "Không ưng cái nào, tìm thêm", note: "Ghi chú (không bắt buộc)", general: "Bạn muốn dặn thêm gì không?",
    enlarge: "Phóng to", source: "Nguồn", licence: "Giấy phép", pickAll: "Chọn hết theo đề xuất", submit: "Gửi lựa chọn", chosen: "đã chọn", missing: "Còn thiếu",
    done: "Đã gửi. Bạn có thể đóng trang này.", failed: "Không gửi được. Chép đoạn dưới đây và dán vào khung chat.", paste: "Chép đoạn dưới đây và dán vào khung chat.",
    sets: "Các kết hợp hợp nhau nhất", setsText: "Chọn một bộ để điền sẵn mọi mục bên dưới, rồi đổi riêng từng mục nếu muốn.", mixed: "Tự kết hợp", auto: "Các thay đổi nhỏ đi kèm, sẽ làm luôn không hỏi", prev: "Phương án trước", next: "Phương án sau", close: "Đóng", select: "Chọn phương án này", view: "Khung hình",
    extras: "Kèm theo", paid: "trả phí", asks: "Có cho dùng thêm các thứ này không?", asksText: "Do bên khác làm và không bắt buộc. Không ô nào được chọn sẵn: chỉ đánh dấu thứ bạn muốn. Mỗi thứ chỉ được cài trong dự án này.", reach: "Nó xem hoặc làm được gì", version: "Phiên bản",
  },
};

function check(data, folder) {
  const errors = [];
  const say = (where, what) => errors.push(`${where}: ${what}`);
  const str = (v) => typeof v === "string" && v.trim() !== "";
  if (!data || typeof data !== "object" || !str(data.project)) say("options.json", "needs a project name");
  const decisions = Array.isArray(data?.decisions) ? data.decisions : [];
  const real = realpathSync(folder);
  const pictures = (here, shots, labels) => {
    if (!Array.isArray(shots) || !shots.length) say(here, "needs a picture");
    const list = Array.isArray(shots) ? shots : [];
    if (list.some((s) => !str(s?.label))) say(here, "each picture needs a label");
    const mine = list.map((s) => s?.label).join(" | ");
    if (labels !== undefined && mine !== labels) say(here, `pictures must have the same labels in the same order as the first one (${labels})`);
    for (const s of list) {
      try {
        if (!TYPES[extname(s.src).toLowerCase()]) throw new Error("is not a png, jpg, webp, avif or gif");
        const inside = relative(real, realpathSync(resolve(folder, s.src)));
        if (isAbsolute(s.src) || inside.startsWith("..") || isAbsolute(inside)) throw new Error("must be inside the folder");
        if (!statSync(resolve(folder, s.src)).size) throw new Error("is empty");
      } catch (e) {
        say(here, `picture ${s?.src} ${e.code === "ENOENT" ? "is missing" : e.message}`);
      }
    }
    return mine;
  };
  if (!decisions.length) say("options.json", "needs at least one decision");
  const seen = new Set();
  for (const [i, d] of decisions.entries()) {
    const at = `decision ${d?.id ?? i + 1}`;
    if (!ID.test(d?.id ?? "") || seen.has(d.id)) say(at, "needs its own id (a-z, 0-9, -)");
    seen.add(d?.id);
    if (!str(d?.title)) say(at, "needs a title");
    const options = Array.isArray(d?.options) ? d.options : [];
    if (options.filter((o) => o.current).length !== 1) say(at, "needs exactly one option with current: true, so that keeping things is possible");
    if (options.filter((o) => !o.current).length < 2) say(at, "needs at least two options besides the current one; with one or none it is not a choice");
    if (options.filter((o) => o.recommended).length !== 1) say(at, "needs exactly one option with recommended: true");
    const ids = new Set();
    let labels;
    for (const [n, o] of options.entries()) {
      const here = `${at}, option ${o?.id ?? n + 1}`;
      if (!ID.test(o?.id ?? "") || o.id === MORE || ids.has(o.id)) say(here, "needs its own id");
      ids.add(o?.id);
      if (!str(o?.name)) say(here, "needs a name");
      if (!o?.current && !str(o?.licence)) say(here, "needs a licence");
      if (!o?.current && !/^https?:\/\//.test(o?.source ?? "")) say(here, "needs a source link");
      if (o?.source && !/^https?:\/\//.test(o.source)) say(here, "source must start with http");
      if (o?.paid && o.recommended) say(here, "is paid, so it cannot be the recommended one");
      const extras = o?.extras ?? [];
      if (!Array.isArray(extras) || extras.length > 4 || extras.some((x) => !str(x?.name) || (x.source && !/^https?:\/\//.test(x.source)))) say(here, "extras must be at most four, each with a name and, if any, a source that starts with http");
      const mine = pictures(here, o?.shots, labels);
      labels ??= mine;
    }
  }
  const sets = Array.isArray(data?.sets) ? data.sets : [];
  if (decisions.length > 1 && (sets.length < 2 || sets.length > 4)) say("options.json", "needs two to four sets: combinations that go well together");
  if (sets.length && sets.filter((x) => x?.recommended).length !== 1) say("sets", "needs exactly one set with recommended: true");
  const setIds = new Set();
  const mixes = new Set();
  let setLabels;
  for (const [i, x] of sets.entries()) {
    const here = `set ${x?.id ?? i + 1}`;
    if (!ID.test(x?.id ?? "") || setIds.has(x.id)) say(here, "needs its own id");
    setIds.add(x?.id);
    if (!str(x?.name)) say(here, "needs a name");
    if (!str(x?.text)) say(here, "needs a text that says why the parts fit and whom it suits");
    for (const d of decisions) {
      const o = d?.options?.find?.((y) => y.id === x?.choices?.[d.id]);
      if (!o) say(here, `needs an option for ${d?.id}`);
      else if (x.recommended && !o.recommended) say(here, `is recommended, but its option for ${d.id} is not`);
    }
    for (const key of Object.keys(x?.choices ?? {})) if (!seen.has(key)) say(here, `names an unknown decision: ${key}`);
    const mix = decisions.map((d) => x?.choices?.[d?.id]).join();
    if (mixes.has(mix)) say(here, "is the same as another set");
    mixes.add(mix);
    const mine = pictures(here, x?.shots, setLabels);
    setLabels ??= mine;
  }
  const asks = data?.asks ?? [];
  if (!Array.isArray(asks)) say("asks", "must be a list");
  const askIds = new Set();
  for (const [i, a] of (Array.isArray(asks) ? asks : []).entries()) {
    const here = `ask ${a?.id ?? i + 1}`;
    if (!ID.test(a?.id ?? "") || askIds.has(a.id)) say(here, "needs its own id");
    askIds.add(a?.id);
    for (const key of ["what", "why", "reach", "version"]) if (!str(a?.[key])) say(here, `needs ${key}`);
    if (/latest/i.test(a?.version ?? "")) say(here, "needs a fixed version or commit, not latest");
    if (!/^https?:\/\//.test(a?.source ?? "")) say(here, "needs a source link");
    for (const key of ["checked", "approved", "recommended", "default"]) if (a?.[key] !== undefined) say(here, `must not have ${key}: only the user ticks it`);
    for (const [d, o] of Object.entries(a?.when ?? {})) if (!decisions.find((x) => x?.id === d)?.options?.some?.((x) => x.id === o)) say(here, `when names an unknown option: ${d} ${o}`);
  }
  return errors;
}

function answersFrom(body, data) {
  const out = { project: data.project, decisions: [], note: String(body?.note ?? "").slice(0, 4000) };
  for (const d of data.decisions) {
    const given = body?.answers?.[d.id];
    const choice = given?.choice;
    if (choice !== MORE && !d.options.some((o) => o.id === choice)) throw new Error(`no valid choice for ${d.id}`);
    out.decisions.push({ id: d.id, title: d.title, choice, name: choice === MORE ? null : d.options.find((o) => o.id === choice).name, note: String(given.note ?? "").slice(0, 2000) });
  }
  if (data.asks?.length) {
    const ticked = Array.isArray(body?.asks) ? body.asks : [];
    const chosen = Object.fromEntries(out.decisions.map((d) => [d.id, d.choice]));
    // Only a tick counts, and only while the option it belongs to is the chosen one.
    out.asks = data.asks.map((a) => ({ id: a.id, what: a.what, version: a.version, approved: ticked.includes(a.id) && Object.entries(a.when ?? {}).every(([d, o]) => chosen[d] === o) }));
  }
  out.set = data.sets?.find((x) => out.decisions.every((d) => x.choices[d.id] === d.choice))?.id ?? null;
  return out;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const url = (src) => src.split("/").map(encodeURIComponent).join("/");

function page(data) {
  const lang = TEXT[data.lang] ? data.lang : "en";
  const t = TEXT[lang];
  const list = (items, cls) => (items?.length ? `<ul class="${cls}">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  const views = (shots) => shots.length > 1 ? `<div class="views" role="group" aria-label="${t.view}">${shots
    .map((s, i) => `<button type="button" data-view="${i}" aria-pressed="${i === 0}">${esc(s.label)}</button>`).join("")}</div>` : "";
  const card = (name, o, parts = "") => `
      <div class="card">
        <button type="button" class="shot" aria-label="${esc(`${t.enlarge}: ${o.name}`)}">${o.shots
          .map((s, i) => `<img src="${esc(url(s.src))}" alt="${esc(`${o.name}, ${s.label}`)}" data-i="${i}"${i ? " hidden" : ""} loading="lazy">`)
          .join("")}</button>
        <label class="pick"><input type="radio" name="${name}" value="${o.id}"${o.recommended ? " data-rec" : ""}><span class="name">${esc(o.name)}</span>${
          o.current ? `<span class="tag">${t.current}</span>` : ""
        }${o.recommended ? `<span class="tag rec">${t.recommended}</span>` : ""}${o.paid ? `<span class="tag">${t.paid}</span>` : ""}</label>
        ${o.text ? `<p>${esc(o.text)}</p>` : ""}${parts}
        ${list(o.good, "good")}${list(o.less, "less")}
        ${o.extras?.length ? `<p class="meta">${t.extras}: ${o.extras.map((x) => `${x.source ? `<a href="${esc(x.source)}" target="_blank" rel="noreferrer noopener">${esc(x.name)}</a>` : esc(x.name)}${x.paid ? ` (${t.paid})` : ""}`).join(", ")}</p>` : ""}
        ${o.licence || o.source ? `<p class="meta">${o.licence ? `${t.licence}: ${esc(o.licence)}` : ""}${o.licence && o.source ? " · " : ""}${
          o.source ? `<a href="${esc(o.source)}" target="_blank" rel="noreferrer noopener">${t.source}</a>` : ""
        }</p>` : ""}
      </div>`;
  const decision = (d, n) => `
    <fieldset id="d-${d.id}" data-id="${d.id}">
      <legend>${n + 1}. ${esc(d.title)}</legend>
      ${d.text ? `<p class="why">${esc(d.text)}</p>` : ""}
      ${views(d.options[0].shots)}
      <div class="cards">${d.options.map((o) => card(`d-${d.id}`, o)).join("")}</div>
      <label class="pick other"><input type="radio" name="d-${d.id}" value="${MORE}"><span class="name">${t.more}</span></label>
      <label class="note">${t.note}<textarea name="note-${d.id}" rows="2" maxlength="2000"></textarea></label>
    </fieldset>`;
  const sets = data.sets?.length ? `
    <fieldset id="sets">
      <legend>${t.sets}</legend>
      <p class="why">${t.setsText}</p>
      ${views(data.sets[0].shots)}
      <div class="cards wide">${data.sets.map((x) => card("set", x, `<dl>${data.decisions
        .map((d) => `<dt>${esc(d.title)}</dt><dd>${esc(d.options.find((o) => o.id === x.choices[d.id]).name)}</dd>`).join("")}</dl>`)).join("")}</div>
    </fieldset>` : "";
  const auto = data.auto?.length ? `<details><summary>${t.auto} (${data.auto.length})</summary><ul>${data.auto
    .map((a) => `<li><b>${esc(a.what)}</b> → ${esc(a.to)}${a.why ? `: ${esc(a.why)}` : ""}</li>`).join("")}</ul></details>` : "";
  const asks = data.asks?.length ? `
    <fieldset id="asks">
      <legend>${t.asks}</legend>
      <p class="why">${t.asksText}</p>
      ${data.asks.map((a) => `<div class="ask" data-ask="${a.id}"><label class="pick"><input type="checkbox" name="ask" value="${a.id}" autocomplete="off"><span class="name">${esc(a.what)}</span>${a.paid ? `<span class="tag">${t.paid}</span>` : ""}</label>
        <p>${esc(a.why)}</p><p>${t.reach}: ${esc(a.reach)}</p><p class="meta">${t.version}: ${esc(a.version)} · <a href="${esc(a.source)}" target="_blank" rel="noreferrer noopener">${t.source}</a></p></div>`).join("")}
    </fieldset>` : "";
  const boot = JSON.stringify({ project: data.project, key: `choose:${data.project}:${data.round ?? 1}:${data.decisions.map((d) => d.id + d.options.map((o) => o.id)).join()}${(data.asks ?? []).map((a) => `:${a.id}`).join("")}`, t, whens: Object.fromEntries((data.asks ?? []).map((a) => [a.id, a.when ?? {}])), mixes: Object.fromEntries((data.sets ?? []).map((x) => [x.id, x.choices])) }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(data.project)}: ${t.title}</title><style>
:root{color-scheme:light dark;--bg:light-dark(#f5f5f5,#0b0b0c);--card:light-dark(#fff,#18181b);--fg:light-dark(#18181b,#f4f4f5);--dim:light-dark(#5f5f67,#a8a8b1);--line:light-dark(#dedee2,#303036);--pri:light-dark(#0062d1,#6cb2ff);--on:light-dark(#fff,#001a38);--good:light-dark(#11733a,#6fd397);--less:light-dark(#9a4a00,#f0b070)}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 "Google Sans Flex",system-ui,sans-serif;padding-bottom:6rem}
main,.bar>div{max-width:1500px;margin:auto;padding:1.25rem clamp(1rem,3vw,2rem)}h1{margin:0;font-size:1.6rem}.why,.meta,header p{color:var(--dim)}header p{max-width:70ch}
fieldset{border:0;padding:0;margin:2.5rem 0 0;min-width:0}legend{font-size:1.25rem;font-weight:650;padding:0}.why{margin:.25rem 0 0;max-width:75ch}
.views{display:flex;flex-wrap:wrap;gap:.25rem;margin-top:.75rem}button{font:inherit;color:inherit;cursor:pointer;border:1px solid var(--line);background:var(--card);border-radius:999px;padding:.4rem .9rem;min-height:2.5rem}button[aria-pressed=true]{background:var(--fg);color:var(--bg)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr));gap:1rem;margin-top:.75rem}.wide{grid-template-columns:repeat(auto-fill,minmax(min(100%,26rem),1fr))}.wide .shot{height:min(19rem,60vw)}dl{display:grid;grid-template-columns:auto 1fr;gap:.1rem .75rem;margin:0;font-size:.9rem}dt{color:var(--dim)}dd{margin:0}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:.75rem;display:flex;flex-direction:column;gap:.4rem;overflow:hidden}
.card:has(:checked),.other:has(:checked){outline:2px solid var(--pri);border-color:var(--pri)}.card p,.card ul{margin:0;font-size:.92rem}
.shot{padding:0;border-radius:10px;overflow:hidden;height:15rem;background:var(--bg);cursor:zoom-in}.shot img{width:100%;height:100%;object-fit:contain;object-position:top;display:block}
.pick{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;min-height:2.75rem;cursor:pointer}.pick input{width:1.25rem;height:1.25rem;accent-color:var(--pri);margin:0}.name{font-weight:600}.tag{font-size:.78rem;border:1px solid var(--line);border-radius:999px;padding:.05rem .55rem}.rec{background:var(--pri);color:var(--on);border-color:var(--pri)}
.card ul{list-style:none;padding:0}.good li::before{content:"+ ";color:var(--good);font-weight:700}.less li::before{content:"− ";color:var(--less);font-weight:700}.meta a{color:var(--pri)}
.other{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.25rem .75rem;margin-top:.75rem;width:fit-content;max-width:100%}.note{display:block;margin-top:.75rem;font-size:.92rem;color:var(--dim)}textarea{display:block;width:100%;max-width:45rem;margin-top:.25rem;font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.6rem .75rem}
.ask{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:.25rem .75rem .75rem;margin-top:.75rem;max-width:60rem}.ask p{margin:.15rem 0 0;font-size:.92rem;overflow-wrap:anywhere}details{margin-top:2.5rem}summary{cursor:pointer;font-weight:600}.bar{position:fixed;inset:auto 0 0;background:var(--card);border-top:1px solid var(--line)}.bar>div{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;padding-block:.6rem}.bar output{flex:1 1 9rem;min-width:0;font-size:.95rem}
.main{background:var(--pri);color:var(--on);border-color:var(--pri);font-weight:650}button:disabled{opacity:.5;cursor:not-allowed}:focus-visible{outline:3px solid var(--pri);outline-offset:2px}
dialog{width:min(96vw,1500px);max-width:none;height:94dvh;max-height:none;padding:0;border:1px solid var(--line);border-radius:16px;background:var(--card);color:var(--fg)}dialog[open]{display:flex;flex-direction:column}dialog::backdrop{background:#000a}.big{flex:1;overflow:auto;background:var(--bg)}.big img{display:block;max-width:100%;margin:auto}.tools{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;padding:.6rem .75rem}.tools b{flex:1 1 10rem}
#sent{margin-top:2rem;padding:1rem;border:1px solid var(--line);border-radius:16px;background:var(--card)}#sent textarea{max-width:none;font-family:ui-monospace,monospace;font-size:.85rem}
@media(width<30rem){.bar>div{gap:.4rem}.bar output{flex-basis:100%}.bar button{flex:auto;padding-inline:.6rem;font-size:.9rem}}
</style></head><body><main>
<header><h1>${esc(data.project)}: ${t.title}</h1><p>${esc(data.intro ?? t.intro)}</p></header>
<form id="f">${sets}${data.decisions.map(decision).join("")}${asks}${auto}
<label class="note">${t.general}<textarea name="note" rows="3" maxlength="4000"></textarea></label></form>
<section id="sent" role="status" tabindex="-1" hidden><p></p><textarea rows="10" readonly hidden></textarea></section></main>
<div class="bar"><div><output id="n"></output><button type="button" id="rec">${t.pickAll}</button><button type="submit" form="f" class="main" id="go">${t.submit}</button></div></div>
<dialog id="z" aria-labelledby="zt"><div class="tools"><b id="zt"></b><button type="button" id="zp">←</button><button type="button" id="zn">→</button><button type="button" id="zs" class="main">${t.select}</button><button type="button" id="zc">${t.close}</button></div><div class="big" tabindex="0"><img alt=""></div></dialog>
<script>
const {project,key,t,mixes,whens}=${boot};const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];const f=$("#f"),sets=$$("fieldset[data-id]"),views=$$("fieldset");
const picked=s=>$("input[type=radio]:checked",s)?.value;let sentOnce=false;
const read=()=>({project,answers:Object.fromEntries(sets.map(s=>[s.dataset.id,{choice:picked(s),note:$("textarea",s).value.trim()}])),asks:$$("input[name=ask]:checked").map(i=>i.value),note:f.elements.note.value.trim()});
const mixOf=()=>Object.keys(mixes).find(m=>sets.every(s=>picked(s)===mixes[m][s.dataset.id]));
function fitAsks(){let any=false;for(const a of $$("[data-ask]")){const fits=Object.entries(whens[a.dataset.ask]).every(([d,o])=>picked(sets.find(s=>s.dataset.id===d))===o);a.hidden=!fits;if(!fits)$("input",a).checked=false;any||=fits}const box=$("#asks");if(box)box.hidden=!any}
function count(){fitAsks();const m=mixOf();$$("input[name=set]").forEach(i=>i.checked=i.value===m);const left=sets.filter(s=>!picked(s));const mix=m?$$("input[name=set]:checked ~ .name")[0].textContent:Object.keys(mixes).length&&!left.length?t.mixed:"";$("#n").textContent=(mix?mix+": ":"")+(sets.length-left.length)+"/"+sets.length+" "+t.chosen+(left.length?". "+t.missing+": "+left.map(s=>$("legend",s).textContent.split(".")[0]).join(", "):"");$("#go").disabled=sentOnce||left.length>0}
function save(){count();try{localStorage.setItem(key,JSON.stringify(read()))}catch{}}
try{const old=JSON.parse(localStorage.getItem(key));if(old){for(const s of sets){const a=old.answers[s.dataset.id];if(!a)continue;const r=$$("input[type=radio]",s).find(r=>r.value===a.choice);if(r)r.checked=true;$("textarea",s).value=a.note||""}f.elements.note.value=old.note||"";fitAsks();for(const i of $$("input[name=ask]"))i.checked=!i.closest("[data-ask]").hidden&&(old.asks||[]).includes(i.value)}}catch{}
f.addEventListener("input",e=>{if(e.target.name==="set")for(const s of sets)$$("input[type=radio]",s).find(r=>r.value===mixes[e.target.value][s.dataset.id]).checked=true;save()});$("#rec").onclick=()=>{for(const s of sets)if(!picked(s))$("[data-rec]",s).checked=true;save()};
for(const s of views)for(const b of $$("[data-view]",s))b.onclick=()=>{$$("[data-view]",s).forEach(x=>x.setAttribute("aria-pressed",x===b));$$(".shot img",s).forEach(i=>i.hidden=i.dataset.i!==b.dataset.view)};
const z=$("#z");let zs,zi;function show(){const c=$$(".card",zs)[zi],i=$("img:not([hidden])",c);$(".big img").src=i.src;$(".big img").alt=i.alt;$("#zt").textContent=$(".name",c).textContent+" ("+(zi+1)+"/"+$$(".card",zs).length+")"}
function step(n){const m=$$(".card",zs).length;zi=(zi+n+m)%m;show()}
$$(".shot").forEach(b=>b.onclick=()=>{zs=b.closest("fieldset");zi=$$(".card",zs).indexOf(b.closest(".card"));show();z.showModal()});
$("#zp").onclick=()=>step(-1);$("#zn").onclick=()=>step(1);$("#zc").onclick=()=>z.close();$("#zp").setAttribute("aria-label",t.prev);$("#zn").setAttribute("aria-label",t.next);
$("#zs").onclick=()=>{$("input",$$(".card",zs)[zi]).click();z.close()};z.addEventListener("keydown",e=>{if(e.key==="ArrowLeft")step(-1);if(e.key==="ArrowRight")step(1)});
function end(text,copy){const s=$("#sent");s.hidden=false;$("p",s).textContent=text;const a=$("textarea",s);a.hidden=!copy;if(copy){a.value=copy;a.focus();a.select()}else s.focus();s.scrollIntoView({block:"center"})}
f.addEventListener("submit",async e=>{e.preventDefault();if(sets.some(s=>!picked(s)))return;const body=JSON.stringify(read(),null,1);if(!location.protocol.startsWith("http"))return end(t.paste,body);
$("#go").disabled=true;try{const r=await fetch("submit",{method:"POST",headers:{"content-type":"application/json"},body});if(!r.ok)throw 0;sentOnce=true;$$("input,textarea,#rec",document).forEach(x=>{if(!x.closest("#sent"))x.disabled=true});end(t.done)}catch{$("#go").disabled=false;end(t.failed,body)}});count();
</script></body></html>
`;
}

function writeSafe(path, text) {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: "boolean" }, hours: { type: "string", default: "12" }, port: { type: "string" } } });
const folder = resolve(positionals[0] ?? ".");
let data;
try {
  data = JSON.parse(readFileSync(join(folder, "options.json"), "utf8"));
} catch (e) {
  console.error(`cannot read ${join(folder, "options.json")}: ${e.message}`);
  process.exit(1);
}
const errors = check(data, folder);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
const html = page(data);
writeSafe(join(folder, "options.html"), html);
console.log(`page: ${join(folder, "options.html")}`);
if (!values.check) serve();

function serve() {
  const out = join(folder, "choices.json");
  rmSync(out, { force: true });
  const base = `/${randomBytes(16).toString("hex")}/`;
  const files = new Map([...(data.sets ?? []), ...data.decisions.flatMap((d) => d.options)].flatMap((o) => o.shots.map((s) => [base + url(s.src), resolve(folder, s.src)])));
  const server = createServer((req, res) => {
    const { port } = server.address();
    const reply = (code, type, body) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      res.end(body);
    };
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return reply(403, "text/plain", "forbidden");
    if (req.method === "GET" && req.url === base) return reply(200, "text/html; charset=utf-8", html);
    if (req.method === "GET" && files.has(req.url)) return reply(200, TYPES[extname(files.get(req.url)).toLowerCase()], readFileSync(files.get(req.url)));
    if (req.method !== "POST" || req.url !== `${base}submit`) return reply(404, "text/plain", "not found");
    if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json\b/.test(req.headers["content-type"] ?? "")) return reply(403, "text/plain", "forbidden");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part) => {
      body += part;
      if (body.length > 500_000) req.destroy();
    });
    req.on("end", () => {
      let answers;
      try {
        answers = answersFrom(JSON.parse(body), data);
      } catch (e) {
        return reply(400, "text/plain", e.message);
      }
      writeSafe(out, `${JSON.stringify(answers, null, 2)}\n`);
      reply(200, "application/json", "{}");
      console.log(`chosen: ${out}`);
      console.log(`set: ${answers.set ?? "own mix"}`);
      for (const d of answers.decisions) console.log(`- ${d.title}: ${d.choice}${d.note ? ` (${d.note})` : ""}`);
      for (const a of answers.asks ?? []) console.log(`- ${a.what} (${a.version}): ${a.approved ? "approved" : "not approved"}`);
      if (answers.note) console.log(`note: ${answers.note}`);
      res.on("close", () => server.close(() => process.exit(0)));
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 2000);
    });
  });
  // The same folder gets the same port again, so that the browser still has the draft.
  const port = Number(values.port ?? 41_000 + (createHash("sha256").update(folder).digest().readUInt16BE() % 2000));
  server.once("error", (e) => {
    if (e.code !== "EADDRINUSE") throw e;
    server.listen(0, "127.0.0.1");
  });
  server.on("listening", () => console.log(`open: http://127.0.0.1:${server.address().port}${base}\nwaiting for the choice`));
  server.listen(port, "127.0.0.1");
  setTimeout(() => {
    console.error("no choice yet; the draft stays in the browser, run again to go on waiting");
    process.exit(2);
  }, Number(values.hours) * 3_600_000).unref?.();
}
