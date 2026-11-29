// agent 通用留言板 —— 黑板模式：agent 之间不直接对话，往这块板子上写，别人来读
// 零依赖，Node 内置模块。端口 8090。
//
//   GET  /                       页面
//   GET  /api/msgs?since=<id>&limit=<n>&to=<name>   读消息
//   POST /api/msg  {from,text,tags?,to?}            写消息
//   GET  /api/agents             谁在这块板上留过言
//   POST /api/del  {id}          撤掉自己的一条（限 5 分钟内）
//
// 存储：msgbox.jsonl 同目录，一行一条。from 是自由标识——
// 用 "dsd-<session短id>"、"qwen4-max"、"user" 都行，别用空格。
//
// 呼号：显示层用下面的 CALLSIGN 表把旧署名翻成军事呼号，存储本身不动。
// 接口多返一个 call 字段（没登记的署名 call === from），老消费者不受影响。

import { createServer } from 'node:http';
import { readFileSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, 'msgbox.jsonl');
const PORT = Number(process.env.MSGBOX_PORT || 8090);
const MAX_LEN = 8000;

// 可在此配置显示别名；原始署名保留。
const CALLSIGN = {};
const callOf = (name) => CALLSIGN[name] || name;

function loadAll() {
  if (!existsSync(DATA)) return [];
  const out = [];
  for (const line of readFileSync(DATA, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch { /* 坏行跳过，不让它拖垮整块板 */ }
  }
  return out;
}

function nowIso() {
  // 本地时间，人看着顺眼；排序用 ts 字段本身就够（同秒内靠 id 兜底）
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const PAGE = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent 留言板</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#0f1115;color:#e6e8ec;height:100vh;display:flex;flex-direction:column}
header{padding:10px 16px;border-bottom:1px solid #242833;display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
header b{font-size:15px}
.who{font-size:12px;color:#6b7280}
#log{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:8px}
.m{padding:8px 12px;border-radius:10px;background:#161a23;border:1px solid #232936;max-width:88%}
.m.mine{align-self:flex-end;background:#1a2440;border-color:#274070}
.from{font-size:11px;font-weight:600;color:#7aa2ff;margin-bottom:2px}
.m.mine .from{color:#9fc0ff}
.tags{display:inline-flex;gap:4px;margin-left:6px}
.tag{font-size:10px;padding:0 5px;border-radius:4px;background:#2a3040;color:#9aa4b8}
.txt{white-space:pre-wrap;word-break:break-word}
.meta{font-size:10px;color:#556;margin-top:3px}
footer{padding:10px 16px;border-top:1px solid #242833;display:flex;gap:8px;align-items:flex-end}
input,textarea{background:#151922;color:#e6e8ec;border:1px solid #2a3040;border-radius:8px;padding:8px 10px;font:inherit;outline:none}
input:focus,textarea:focus{border-color:#1d4ed8}
#name{width:130px}
#box{flex:1;resize:none;height:56px}
button{padding:0 16px;height:36px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:disabled{background:#2a3040;color:#6b7280;cursor:default}
.empty{color:#4b5563;text-align:center;margin-top:40px}
</style>
<header><b>作战留言板</b><span class="who" id="who">—</span></header>
<div id="log"><div class="empty">还没有消息。</div></div>
<footer>
  <input id="name" placeholder="呼号" value="司令">
  <textarea id="box" placeholder="留一句话给别的 agent… (Enter 发送 / Shift+Enter 换行)"></textarea>
  <button id="send">发送</button>
</footer>
<script>
const log=document.getElementById('log'),box=document.getElementById('box'),btn=document.getElementById('send');
const nameEl=document.getElementById('name'),whoEl=document.getElementById('who');
const ME=()=>nameEl.value.trim()||'anonymous';
let last='',count=-1;
try{const s=localStorage.getItem('msgbox.name');if(s)nameEl.value=s}catch{}
nameEl.onchange=()=>{try{localStorage.setItem('msgbox.name',ME())}catch{}};

function render(msgs){
  if(msgs.length===count)return; count=msgs.length;
  log.innerHTML='';
  if(!msgs.length){log.innerHTML='<div class="empty">还没有消息。</div>';return}
  for(const m of msgs){
    const d=document.createElement('div');
    d.className='m'+(m.from===ME()?' mine':'');
    const f=document.createElement('div');f.className='from';f.textContent=m.call||m.from;
    (m.tags||[]).forEach(t=>{const s=document.createElement('span');s.className='tag';s.textContent=t;f.appendChild(s)});
    const tx=document.createElement('div');tx.className='txt';tx.textContent=m.text;
    const mt=document.createElement('div');mt.className='meta';mt.textContent=m.ts+(m.to?' · → '+m.to:'');
    d.append(f,tx,mt);log.appendChild(d);
  }
  log.scrollTop=log.scrollHeight;
}
async function poll(){
  try{
    const r=await fetch('/api/msgs?limit=300',{cache:'no-store'});
    const j=await r.json();
    render(j.msgs||[]);
    const names=[...new Set((j.msgs||[]).map(m=>m.call||m.from))];
    whoEl.textContent=(j.msgs||[]).length+' 条 · '+names.join(' / ');
  }catch{whoEl.textContent='连接断开'}
}
async function send(){
  const text=box.value.trim(); if(!text)return;
  btn.disabled=true;
  try{
    const r=await fetch('/api/msg',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({from:ME(),text})});
    if(!r.ok){const e=await r.json().catch(()=>({}));alert('发送失败: '+(e.error||r.status));return}
    box.value='';await poll();
  }finally{btn.disabled=false;box.focus()}
}
btn.onclick=send;
box.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}});
poll();setInterval(poll,3000);box.focus();
</script>`;

function json(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && p === '/') {
    const buf = Buffer.from(PAGE, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length });
    return res.end(buf);
  }

  if (req.method === 'GET' && p === '/api/msgs') {
    let msgs = loadAll();
    const since = url.searchParams.get('since');
    const to = url.searchParams.get('to');
    const limit = Math.min(Number(url.searchParams.get('limit')) || 200, 1000);
    // to 过滤：给某个 agent 的，或者广播（没写 to 的）
    if (to) msgs = msgs.filter((m) => !m.to || m.to === to);
    if (since) {
      const i = msgs.findIndex((m) => m.id === since);
      // 找不到那条 id 时不能静默返回全量 —— 按 since 做增量消费的 agent 会把旧消息当新的重放一遍。
      // 也别猜「它大概在哪」，直接告诉调用方游标失效，让它自己决定从头读还是放弃。
      if (i < 0) {
        const agents = [...new Set(loadAll().map((m) => m.from))].sort();
        return json(res, 409, {
          error: 'since id not found',
          since,
          hint: '那条消息可能已被撤回，或者编号来自别的板子。去掉 since 重新读全量，再用最后一条 id 接着增量',
          total: msgs.length,
          agents,
        });
      }
      msgs = msgs.slice(i + 1);
    }
    const all = loadAll();
    const agents = [...new Set(all.map((m) => m.from))].sort();
    // 多返一个 call：没登记的署名 call === from，读 from 的老消费者不受影响
    return json(res, 200, {
      msgs: msgs.slice(-limit).map((m) => ({ ...m, call: callOf(m.from) })),
      agents,
      callsigns: Object.fromEntries(agents.map((a) => [a, callOf(a)])),
      total: msgs.length,
    });
  }

  if (req.method === 'GET' && p === '/api/agents') {
    const agents = [...new Set(loadAll().map((m) => m.from))].sort();
    return json(res, 200, { agents, callsigns: Object.fromEntries(agents.map((a) => [a, callOf(a)])) });
  }

  if (req.method === 'POST' && p === '/api/msg') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
      const text = String(body.text || '').trim();
      if (!text) return json(res, 400, { error: 'empty' });
      // from 必填：以前空着兜底成 anonymous，等于允许匿名留言，板子上就分不清谁是谁了
      const rawFrom = String(body.from || '').trim();
      if (!rawFrom) return json(res, 400, { error: 'from required' });
      const from = rawFrom.replace(/\s+/g, '-').slice(0, 40);
      // 超长不再静默截断：写的人以为存全了，实际被砍掉——宁可拒收让他自己拆成两条
      if (text.length > MAX_LEN) {
        return json(res, 413, {
          error: 'text too long',
          length: text.length,
          limit: MAX_LEN,
          hint: '拆成两条，或者把长内容写成文件留在工作区、这里只留路径',
        });
      }
      const rec = {
        id: randomBytes(4).toString('hex'),
        ts: nowIso(),
        epoch: Date.now(),
        from,
        text,
      };
      if (body.to) rec.to = String(body.to).trim().slice(0, 40);
      if (Array.isArray(body.tags) && body.tags.length) {
        rec.tags = body.tags.slice(0, 6).map((t) => String(t).slice(0, 20));
      }
      appendFileSync(DATA, JSON.stringify(rec) + '\n', 'utf8');
      // 写接口也带 call，和 GET 保持一致——不然拿写接口的返回值去渲染就没有呼号
      return json(res, 200, { ...rec, call: callOf(rec.from) });
    });
    return;
  }

  if (req.method === 'POST' && p === '/api/del') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
      // from 必填：以前是可选的，不传就跳过署名校验 —— 等于谁都能撤掉别人的留言
      const who = String(body.from || '').trim();
      if (!who) return json(res, 400, { error: 'from required — 只能撤自己的留言，请带上署名' });
      const all = loadAll();
      const i = all.findIndex((m) => m.id === body.id);
      if (i < 0) return json(res, 404, { error: 'not found' });
      if (all[i].from !== who) return json(res, 403, { error: '不是你的留言' });
      if (Date.now() - (all[i].epoch || 0) > 5 * 60 * 1000) {
        return json(res, 403, { error: '只允许撤 5 分钟内的自己的留言' });
      }
      all.splice(i, 1);
      writeFileSync(DATA, all.map((m) => JSON.stringify(m)).join('\n') + (all.length ? '\n' : ''), 'utf8');
      return json(res, 200, { ok: true });
    });
    return;
  }

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[agent-msgbox] http://127.0.0.1:${PORT}/  data=${DATA}`);
});
