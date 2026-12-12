/**
 * Memory Box — 记忆写入队列面板（Host 半边）
 *
 * 数据源：OpenViking 插件的离线待写队列（默认 ~/.openviking/pending）。
 *   *.json        已排队
 *   *.processing  正在写入
 *   消失          视为已写入（本次 DSH 运行内记录，最多 100 条）
 *   pending.hold  单条“关闭”：下次 DSH 启动自动放回
 *   pending.discard 单条“清理”：不参与写入，可一键恢复
 */

import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";

export const name = "dsh-memory-box";
export const inject = ["connection"];

const CACHE_MS = 1000;
const MAX_QUEUED = 300;
const MAX_IMPORTED = 100;
const MAX_SIDES = 200;

const PAUSE_FLAG = join(homedir(), ".openviking", "memory-box-paused");
const rootDir = () => process.env.OPENVIKING_PENDING_DIR || join(homedir(), ".openviking", "pending");
const dirOf = (kind) =>
  kind === "pending" ? rootDir() : kind === "paused" ? rootDir() + ".paused" : join(rootDir() + "." + kind);
const ovHome = () => join(homedir(), ".openviking");

async function exists(path) {
  try { await stat(path); return true; } catch { return false; }
}

async function namesIn(dir, suffix) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.endsWith(suffix)).map((e) => e.name);
  } catch {
    return [];
  }
}

const baseOf = (name) => name.replace(/\.(json|processing)$/, "");

// ── 会话标题 ─────────────────────────────────────────────
let titleCache = { at: 0, map: new Map() };
async function sessionTitles() {
  if (Date.now() - titleCache.at < 30000) return titleCache.map;
  const map = new Map();
  const dir = join(homedir(), ".dsh", "storages", "session_projcache", "sessions");
  for (const name of await namesIn(dir, ".json")) {
    try {
      const doc = JSON.parse(await readFile(join(dir, name), "utf8"));
      const title = doc?.record?.rows?.title?.val;
      if (typeof title === "string" && title) {
        const uuid = name.replace(/^session-/, "").replace(/\.json$/, "");
        map.set("dsh-session-" + uuid, title);
        map.set("dsh-" + uuid, title);
      }
    } catch {
      // 跳过损坏的缓存
    }
  }
  titleCache = { at: Date.now(), map };
  return map;
}

function previewOf(payload) {
  try {
    const parts = payload?.parts;
    if (Array.isArray(parts)) {
      const text = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ").trim();
      if (text) return text.replace(/\s+/g, " ").slice(0, 140);
      const kinds = [...new Set(parts.map((p) => p?.type).filter((v) => typeof v === "string"))];
      if (kinds.length) return "[" + kinds.join("/") + "]";
    }
    if (typeof payload?.text === "string") return payload.text.replace(/\s+/g, " ").slice(0, 140);
    return "";
  } catch {
    return "";
  }
}

async function readMeta(dir, name) {
  try {
    const raw = await readFile(join(dir, name), "utf8");
    const parsed = JSON.parse(raw);
    return {
      base: baseOf(name),
      name,
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : "(unknown)",
      type: parsed.type || "unknown",
      createdAt: Number(parsed.createdAt) || 0,
      retries: Number(parsed.retries) || 0,
      preview: previewOf(parsed.payload),
      bytes: Buffer.byteLength(raw),
    };
  } catch {
    return null;
  }
}

// ── 本轮状态 ─────────────────────────────────────────────
let snapshot = new Map();
const suppressed = new Map();

// ── 已导入记录（落盘，重启页面/插件都不丢）────────────────
const IMPORTED_STORE = join(ovHome(), "memory-box-imported.json");
const MAX_STORE = 500;
let store = { clearedBefore: 0, tasks: [], records: [], lastWorkRowid: 0 };
let storeLoaded = false;
let lastDbScan = 0;
let saveTimer = null;
let saving = false;

async function loadStore() {
  if (storeLoaded) return store;
  storeLoaded = true;
  try {
    const raw = JSON.parse(await readFile(IMPORTED_STORE, "utf8"));
    if (raw && Array.isArray(raw.records)) {
      store = {
        clearedBefore: Number(raw.clearedBefore) || 0,
        tasks: Array.isArray(raw.tasks) ? raw.tasks.filter((t) => typeof t === "string") : [],
        records: raw.records.filter((r) => r && typeof r === "object"),
        lastWorkRowid: Number(raw.lastWorkRowid) || 0,
      };
    }
  } catch {
    // 首次运行，没有记录文件
  }
  if (store.records.length > MAX_STORE) store.records = store.records.slice(-MAX_STORE);
  return store;
}

function scheduleSave() {
  if (saving || saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    saving = true;
    try {
      await mkdir(ovHome(), { recursive: true });
      await writeFile(IMPORTED_STORE, JSON.stringify(store), "utf8");
    } catch {
      // 写不了也不影响面板
    } finally {
      saving = false;
    }
  }, 1200);
}

function pushRecord(record) {
  const key = record.base || record.sessionId + ":" + record.at;
  if (store.records.some((r) => (r.base || r.sessionId + ":" + r.at) === key)) return;
  store.records.push(record);
  if (store.records.length > MAX_STORE) store.records = store.records.slice(-MAX_STORE);
  scheduleSave();
}

/** 从 OpenViking 任务库增量统计写入成功的条目（每条 Embedding / Inline 完成 = 一条记忆写入）。 */
async function scanDbWrites(titles) {
  let db = null;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(join(ovHome(), "data", "task_store", "tasks.db"), { readOnly: true });
    const rows = db
      .prepare(
        "select w.rowid as rid, w.finished_at as at, w.task_id as tid, t.resource_id as sid, t.task_type as ttype " +
          "from ov_tasks_works w left join ov_tasks t on t.task_id = w.task_id " +
          "where w.rowid > ? and w.state = 'done' and w.queue_name in ('Embedding','Inline') " +
          "order by w.rowid limit 300"
      )
      .all(Number(store.lastWorkRowid) || 0);
    if (!rows.length) return 0;
    let added = 0;
    let maxRowid = Number(store.lastWorkRowid) || 0;
    for (const row of rows) {
      const rid = Number(row.rid) || 0;
      if (rid > maxRowid) maxRowid = rid;
      const at = (Number(row.at) || 0) * 1000;
      if (!at || at <= store.clearedBefore) continue;
      // 同一时刻已经由“看到队列文件消失”记过，就不重复
      if (store.records.some((r) => r.source !== "db" && Math.abs((r.at || 0) - at) < 4000)) continue;
      const sessionId = row.ttype === "session_commit" ? String(row.sid || "") : "";
      store.records.push({
        base: "work:" + rid,
        name: "",
        sessionId,
        title: sessionId ? titles.get(sessionId) || "" : "",
        type: sessionId ? "写入" : "记忆条目",
        preview: "",
        at,
        source: "db",
      });
      added += 1;
    }
    const movedWatermark = maxRowid !== (Number(store.lastWorkRowid) || 0);
    store.lastWorkRowid = maxRowid;
    if (added > 0 || movedWatermark) {
      if (store.records.length > MAX_STORE) store.records = store.records.slice(-MAX_STORE);
      scheduleSave();
    }
    return added;
  } catch {
    // node:sqlite 不可用或库被占用：只做前向的“文件消失”记录
    return 0;
  } finally {
    try { db?.close?.(); } catch { /* 忽略 */ }
  }
}
function importedView(titles) {
  return store.records
    .map((r) => ({
      base: r.base || "",
      name: r.name || "",
      sessionId: r.sessionId || "",
      title: r.title || titles.get(r.sessionId) || "",
      type: r.type || "写入",
      preview: r.preview || "",
      importedAt: Number(r.at) || 0,
    }))
    .sort((a, b) => b.importedAt - a.importedAt)
    .slice(0, MAX_IMPORTED);
}

function suppress(bases) {
  const until = Date.now() + 60000;
  for (const base of bases) suppressed.set(base, until);
}

let cache = { at: 0, value: null };
const invalidate = () => { cache = { at: 0, value: null }; };

async function collect() {
  const titles = await sessionTitles();
  const paused = await exists(PAUSE_FLAG);

  const queuedNames = await namesIn(dirOf("pending"), ".json");
  const processingNames = await namesIn(dirOf("pending"), ".processing");
  const pausedNames = paused ? await namesIn(dirOf("paused"), ".json") : [];
  const holdNames = await namesIn(dirOf("hold"), ".json");
  const discardNames = await namesIn(dirOf("discard"), ".json");

  const queued = [];
  const processing = [];
  const hold = [];
  const discard = [];
  const sessions = new Map();
  const current = new Map();
  let bytes = 0;
  let retrying = 0;

  const bump = (meta, kind) => {
    const s = sessions.get(meta.sessionId) || {
      sessionId: meta.sessionId,
      title: titles.get(meta.sessionId) || "",
      queued: 0, processing: 0, oldest: Number.POSITIVE_INFINITY, maxRetries: 0,
    };
    s[kind] += 1;
    if (meta.createdAt && meta.createdAt < s.oldest) s.oldest = meta.createdAt;
    if (meta.retries > s.maxRetries) s.maxRetries = meta.retries;
    sessions.set(meta.sessionId, s);
  };

  for (const name of queuedNames) {
    const meta = await readMeta(dirOf("pending"), name);
    if (!meta) continue;
    meta.title = titles.get(meta.sessionId) || "";
    meta.state = paused ? "paused" : "pending";
    queued.push(meta);
    current.set(meta.base, meta);
    bytes += meta.bytes;
    if (meta.retries > 0) retrying += 1;
    bump(meta, "queued");
  }

  for (const name of processingNames) {
    const meta = await readMeta(dirOf("pending"), name);
    if (!meta) continue;
    meta.title = titles.get(meta.sessionId) || "";
    meta.state = "processing";
    try {
      const st = await stat(join(dirOf("pending"), name));
      meta.startedAt = st.mtimeMs;
    } catch {
      meta.startedAt = 0;
    }
    processing.push(meta);
    current.set(meta.base, meta);
    bytes += meta.bytes;
    bump(meta, "processing");
  }

  for (const name of pausedNames) {
    const meta = await readMeta(dirOf("paused"), name);
    if (!meta) continue;
    meta.title = titles.get(meta.sessionId) || "";
    meta.state = "paused";
    queued.push(meta);
    current.set(meta.base, meta);
    bytes += meta.bytes;
    bump(meta, "queued");
  }

  for (const name of holdNames) {
    const meta = await readMeta(dirOf("hold"), name);
    if (!meta) continue;
    meta.title = titles.get(meta.sessionId) || "";
    meta.state = "hold";
    hold.push(meta);
  }

  for (const name of discardNames) {
    const meta = await readMeta(dirOf("discard"), name);
    if (!meta) continue;
    meta.title = titles.get(meta.sessionId) || "";
    meta.state = "discard";
    discard.push(meta);
  }

  await loadStore();
  if (Date.now() - lastDbScan > 3000) {
    lastDbScan = Date.now();
    await scanDbWrites(titles);
  }

  const seen = new Set([...current.keys(), ...holdNames.map(baseOf), ...discardNames.map(baseOf)]);
  for (const [base, meta] of snapshot) {
    if (seen.has(base)) continue;
    if (suppressed.has(base) && suppressed.get(base) > Date.now()) continue;
    pushRecord({
      base,
      name: meta.name || "",
      sessionId: meta.sessionId || "",
      title: meta.title || titles.get(meta.sessionId) || "",
      type: meta.type || "写入",
      preview: meta.preview || "",
      at: Date.now(),
    });
  }
  for (const [k, until] of suppressed) if (until < Date.now()) suppressed.delete(k);
  snapshot = current;

  const byNewest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
  queued.sort(byNewest);
  processing.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  hold.sort(byNewest);
  discard.sort(byNewest);

  const importedCount = store.records.length;
  const total = importedCount + queued.length + processing.length;

  return {
    paused,
    now: Date.now(),
    server: null,
    counts: {
      queued: queued.length,
      processing: processing.length,
      imported: importedCount,
      hold: hold.length,
      discard: discard.length,
      total: queued.length + processing.length,
    },
    progress: { imported: importedCount, total, percent: total ? Math.round((importedCount / total) * 100) : 0 },
    sessions: [...sessions.values()]
      .map((s) => ({ ...s, oldest: Number.isFinite(s.oldest) ? s.oldest : null }))
      .sort((a, b) => b.queued + b.processing - (a.queued + a.processing)),
    queued: queued.slice(0, MAX_QUEUED),
    processing,
    imported: importedView(titles),
    hold: hold.slice(0, MAX_SIDES),
    discard: discard.slice(0, MAX_SIDES),
    retrying,
    bytes,
    dir: rootDir(),
  };
}

async function state() {
  if (cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  const value = await collect();
  cache = { at: Date.now(), value };
  return value;
}

// ── 健康检查与诊断 ───────────────────────────────────────
async function readOvcli() {
  try {
    const conf = JSON.parse(await readFile(join(ovHome(), "ovcli.conf"), "utf8"));
    return { ok: true, url: typeof conf.url === "string" ? conf.url : "", hasKey: Boolean(conf.api_key), raw: conf };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), url: "", hasKey: false, raw: {} };
  }
}

async function serverHealth() {
  const conf = await readOvcli();
  const url = (conf.url || "http://127.0.0.1:1933").replace(/\/+$/, "");
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
    return { url, up: response.ok, status: response.status };
  } catch (error) {
    return { url, up: false, error: error instanceof Error ? error.message : String(error), code: error?.cause?.code || "" };
  }
}

async function tail(file, lines = 8, maxLine = 200) {
  try {
    const text = await readFile(file, "utf8");
    return text
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-lines)
      .map((line) => (line.length > maxLine ? line.slice(0, maxLine) + "…" : line))
      .join("\n");
  } catch {
    return "";
  }
}

function classify(error, conf, logTail) {
  const text = String(error || "");
  if (!conf.ok) {
    return {
      cause: "config-missing",
      kind: "插件侧配置问题",
      headline: "找不到 OpenViking 的配置，插件不知道连哪里",
      detail: [`配置文件不存在或不是合法 JSON：${join(ovHome(), "ovcli.conf")}`, text.slice(0, 200)],
      steps: [
        `新建 ${join(ovHome(), "ovcli.conf")}，内容：{"url":"http://127.0.0.1:1933"}`,
        "保存后回本面板点一下“自动修复”，或重启 DSH",
      ],
    };
  }
  if (/ECONNREFUSED|fetch failed|connect/i.test(text)) {
    return {
      cause: "service-down",
      kind: "服务未启动",
      headline: "OpenViking 服务没有在监听端口（进程没起或已崩溃）",
      detail: [
        `地址：${conf.url || "http://127.0.0.1:1933"}`,
        `底层错误：${text.slice(0, 160)}`,
        logTail ? "服务日志末尾：\n" + logTail : "没有读到 server.log",
      ],
      steps: [
        `双击运行 ${join(ovHome(), "start-server.cmd")}（点这行文字会直接执行它）`,
        `看 ${join(ovHome(), "server.log")} 末尾有没有 Traceback`,
        "服务起来后，健康检查 http://127.0.0.1:1933/health 应返回 200",
      ],
    };
  }
  if (/timeout|abort/i.test(text)) {
    return {
      cause: "timeout",
      kind: "连接超时",
      headline: "端口有响应但超时，常见于服务卡死、代理拦截或防火墙",
      detail: [`地址：${conf.url}`, `底层错误：${text.slice(0, 160)}`],
      steps: [
        "确认没有代理软件拦截 127.0.0.1 的请求",
        "重启 OpenViking 服务后再试",
        "用浏览器直接打开 /health 看是否卡住",
      ],
    };
  }
  return {
    cause: "unknown",
    kind: "未知错误",
    headline: "健康检查失败，但错误不在常见类型里",
    detail: [`地址：${conf.url}`, `底层错误：${text.slice(0, 200)}`, logTail ? "服务日志末尾：\n" + logTail : ""],
    steps: ["查看 server.log 末尾", "重启服务", "仍然不行就点“自动修复”让 harness 排查"],
  };
}

async function defaultWorkspace() {
  try {
    const doc = JSON.parse(await readFile(join(homedir(), ".dsh", "storages", "workspace.json"), "utf8"));
    const findDefault = (node) => {
      if (!node || typeof node !== "object") return null;
      if (typeof node.defaultWorkspaceId === "string") return node;
      for (const value of Object.values(node)) {
        const hit = findDefault(value);
        if (hit) return hit;
      }
      return null;
    };
    const stateDoc = findDefault(doc);
    const table = doc?.tables?.workspaces ?? {};
    const id = stateDoc?.defaultWorkspaceId;
    const record = id ? table[id] : undefined;
    if (record?.path) return { id, path: record.path, title: record.title || "" };
    for (const [key, value] of Object.entries(table)) {
      if (value?.path) return { id: key, path: value.path, title: value.title || "" };
    }
  } catch {
    // 读不到就用进程目录
  }
  return { id: null, path: process.cwd(), title: "" };
}

async function diagnose() {
  const conf = await readOvcli();
  const health = await serverHealth();
  const logTail = await tail(join(ovHome(), "server.log"));
  const info = health.up
    ? { cause: "ok", kind: "正常", headline: "服务在线", detail: [`地址：${health.url}`], steps: [] }
    : classify(health.error || health.code || "", conf, logTail);
  const queuedNow = (await namesIn(dirOf("pending"), ".json")).length;
  const workspace = await defaultWorkspace();
  const base = {
    ...info,
    workspaceId: workspace.id,
    workspacePath: workspace.path,
    url: health.up ? health.url : conf.url || "http://127.0.0.1:1933",
    up: health.up,
    status: health.status ?? null,
    configPath: join(ovHome(), "ovcli.conf"),
    serverConfPath: join(ovHome(), "ov.conf"),
    startScript: join(ovHome(), "start-server.cmd"),
    logPath: join(ovHome(), "server.log"),
    queueDir: rootDir(),
    queued: queuedNow,
    logTail,
  };
  return { ...base, prompt: buildFixPrompt(base) };
}

function buildFixPrompt(diag) {
  return [
    "你是 DSH 的自动修复代理。用户点了「记忆队列」面板里的“自动修复”，请你直接动手把下面的故障修好，不要反问用户。",
    "",
    "【故障现象】OpenViking 记忆服务离线，队列条目无法写入记忆库。",
    "【诊断结论】" + diag.kind + " — " + diag.headline,
    "【证据】",
    ...diag.detail.filter(Boolean).map((d) => "- " + String(d).replace(/\n/g, "\n  ")),
    "【相关路径】",
    "- 客户端配置：" + diag.configPath,
    "- 服务端配置：" + diag.serverConfPath,
    "- 启动脚本：" + diag.startScript,
    "- 服务日志：" + diag.logPath,
    "- 待写队列：" + diag.queueDir + "（当前 " + diag.queued + " 条）",
    "",
    "【要求】",
    "1. 先读日志和配置，确认真实原因，再改。",
    "2. 按最小改动修复（启动服务 / 修配置 / 补依赖 / 换端口），每步之后复测 http://127.0.0.1:1933/health。",
    "3. 服务恢复后确认 pending 队列开始减少；不要删除队列里的任何文件。",
    "4. 最后用一句话总结：根因、改了什么、现在是否健康。",
  ].join("\n");
}

let ctxRef = null;

function svc(name) {
  try {
    return ctxRef?.get?.(name);
  } catch {
    return undefined;
  }
}

async function autoFix() {
  const diag = await diagnose();
  if (diag.up) return { ok: true, alreadyUp: true };
  const agents = svc("agents");
  if (!agents || typeof agents.create !== "function") {
    return { ok: false, message: "无法创建会话（当前 DSH 没提供 agents 服务）" };
  }
  const workspace = await defaultWorkspace();
  const cwd = workspace.path || process.cwd();
  const sessionId = "session-" + randomUUID();
  const defaults = svc("agentDefaultModel");
  let selection;
  try {
    selection = typeof defaults?.currentSelection === "function" ? defaults.currentSelection() : undefined;
  } catch {
    selection = undefined;
  }
  let attached = false;
  try {
    const { agent } = await agents.create({
      sessionId,
      meta: { cwd, workspaceId: workspace.id || undefined },
      ...(selection ? { agentOptions: { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort } } : {}),
    });
    const registry = svc("workspaceRegistry");
    try {
      const target = registry?.resolveByPath?.(cwd) || (workspace.id ? registry?.get?.(workspace.id) : undefined);
      if (target && typeof target.attachSession === "function") {
        await target.attachSession(sessionId);
        attached = true;
      }
    } catch {
      // 挂不进工作区也能修，只是会出现在“未分组”里
    }
    await recordFixSession(sessionId);
    const { createUserMessage } = await import("@deepseek-ai/dsh-llm");
    agent.followup(createUserMessage({ content: [{ type: "text", text: buildFixPrompt(diag) }], source: { kind: "user" } }));
    invalidate();
    return { ok: true, sessionId, attached, workspaceId: workspace.id || null, cwd };
  } catch (error) {
    await recordFixSession(sessionId);
    return { ok: false, sessionId, message: error instanceof Error ? error.message : String(error) };
  }
}
// ── 手动补写 ─────────────────────────────────────────────
async function replayBatch(limit) {
  const conf = await readOvcli();
  const base = (conf.url || "http://127.0.0.1:1933").replace(/\/+$/, "");
  const headers = { "content-type": "application/json" };
  if (conf.hasKey && typeof conf.raw.api_key === "string") headers.authorization = "Bearer " + conf.raw.api_key;
  const names = (await namesIn(dirOf("pending"), ".json")).slice(0, Math.max(1, Math.min(200, Number(limit) || 25)));
  const titles = await sessionTitles();
  let ok = 0;
  let fail = 0;
  let lastError = "";
  for (const name of names) {
    const path = join(dirOf("pending"), name);
    let entry;
    try { entry = JSON.parse(await readFile(path, "utf8")); } catch { continue; }
    const sid = encodeURIComponent(entry.sessionId || "");
    const isCommit = entry.type === "commitSession";
    const endpoint = `/api/v1/sessions/${sid}/${isCommit ? "commit" : "messages"}`;
    try {
      const response = await fetch(base + endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(isCommit ? entry.payload || {} : entry.payload),
        signal: AbortSignal.timeout(20000),
      });
      if (response.ok) {
        await unlink(path);
        const base0 = baseOf(name);
        suppress([base0]);
        await loadStore();
        pushRecord({
          base: base0,
          name,
          sessionId: entry.sessionId || "",
          title: titles.get(entry.sessionId) || "",
          type: entry.type || "写入",
          preview: previewOf(entry.payload),
          at: Date.now(),
        });
        ok += 1;
      } else {
        fail += 1;
        lastError = "HTTP " + response.status;
      }
    } catch (error) {
      fail += 1;
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  invalidate();
  return { ok, fail, remaining: (await namesIn(dirOf("pending"), ".json")).length, lastError };
}

// ── 文件动作 ─────────────────────────────────────────────
async function move(from, to) {
  await mkdir(to, { recursive: true });
  await rename(from, join(to, from.split(/[\\/]/).pop()));
}

async function locate(file) {
  const base = String(file || "").split(/[\\/]/).pop();
  if (!base || base.includes("..")) return null;
  const candidates = [
    ["pending", dirOf("pending"), base.endsWith(".processing") ? base : base + ".json"],
    ["pending", dirOf("pending"), base],
    ["paused", dirOf("paused"), base.endsWith(".json") ? base : base + ".json"],
    ["hold", dirOf("hold"), base],
    ["discard", dirOf("discard"), base],
  ];
  for (const [kind, dir, name] of candidates) {
    const path = join(dir, name);
    if (await exists(path)) return { kind, dir, name, path, base: baseOf(name) };
  }
  return null;
}

async function act(file, action) {
  const item = await locate(file);
  if (!item) {
    // 可能刚被自动放回队列/已写入，视为已恢复，避免用户以为按钮坏了
    if (action === "restore" || action === "keep") return { ok: true, message: "该条目已不在暂存区" };
    return { ok: false, message: "条目已不在队列中（可能刚被写入或清理）" };
  }
  suppress([item.base]);
  if (action === "keep" || action === "restore") {
    if (item.kind === "hold" || item.kind === "discard") await move(item.path, dirOf("pending"));
    return { ok: true };
  }
  if (action === "hold") {
    if (item.kind !== "hold") await move(item.path, dirOf("hold"));
    return { ok: true };
  }
  if (action === "discard") {
    if (item.kind !== "discard") await move(item.path, dirOf("discard"));
    return { ok: true };
  }
  return { ok: true };
}

/** 暂停：停掉 OpenViking 服务 —— 服务在时，记忆是直写的，只有服务停了才会进队列。 */
async function pause() {
  await mkdir(ovHome(), { recursive: true });
  try { await writeFile(PAUSE_FLAG, new Date().toISOString(), "utf8"); } catch { /* 忽略 */ }
  const stopped = await stopServer();
  invalidate();
  return { paused: true, stopped };
}

async function resume() {
  try { await unlink(PAUSE_FLAG); } catch { /* 本来就没暂停 */ }
  // 兼容老版本：曾把队列整目录改名为 pending.paused，搬回来
  const pausedDir = dirOf("paused");
  if (await exists(pausedDir)) {
    const names = await namesIn(pausedDir, ".json");
    suppress(names.map(baseOf));
    await mkdir(dirOf("pending"), { recursive: true });
    const existing = new Set(await namesIn(dirOf("pending"), ".json"));
    for (const name of names) {
      if (existing.has(name)) continue;
      try { await rename(join(pausedDir, name), join(dirOf("pending"), name)); } catch { /* 留着 */ }
    }
  }
  const started = await startServer();
  // 等服务起来，再把积压推一批
  let up = false;
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    const health = await serverHealth();
    if (health.up) { up = true; break; }
  }
  let replayed = null;
  if (up) {
    try { replayed = await replayBatch(100); } catch { /* 补写失败不影响恢复 */ }
  }
  invalidate();
  return { paused: false, started, up, replayed };
}

async function serverPid() {
  const { execFile } = await import("node:child_process");
  let port = "1933";
  try {
    const conf = JSON.parse(await readFile(join(ovHome(), "ovcli.conf"), "utf8"));
    const m = /:(\d+)/.exec(String(conf.url || ""));
    if (m) port = m[1];
  } catch {
    // 用默认端口
  }
  const stdout = await new Promise((resolve) => {
    execFile("netstat", ["-ano"], { windowsHide: true, timeout: 8000 }, (error, out) => resolve(String(out || "")));
  });
  for (const line of stdout.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    if (!new RegExp("[:.]" + port + "\\s").test(line)) continue;
    const pid = line.trim().split(/\s+/).pop();
    if (/^\d+$/.test(pid)) return pid;
  }
  return null;
}

async function stopServer() {
  const pid = await serverPid();
  if (!pid) return false;
  const { execFile } = await import("node:child_process");
  await new Promise((resolve) => execFile("taskkill", ["/PID", pid, "/T", "/F"], { windowsHide: true }, () => resolve()));
  await new Promise((r) => setTimeout(r, 800));
  const still = await serverPid();
  return !still;
}

async function startServer() {
  const script = join(ovHome(), "start-server.cmd");
  if (!(await exists(script))) return false;
  try {
    const child = spawn("cmd.exe", ["/c", script], { detached: true, stdio: "ignore", windowsHide: true, creationFlags: 0x08000000 });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
/** 启动时把“关闭”的条目放回队列：下次启动继续录入。 */
async function restoreHold() {
  const holdDir = dirOf("hold");
  if (!(await exists(holdDir))) return;
  const names = await namesIn(holdDir, ".json");
  if (names.length === 0) return;
  suppress(names.map(baseOf));
  const active = dirOf("pending");
  await mkdir(active, { recursive: true });
  const existing = new Set(await namesIn(active, ".json"));
  for (const name of names) {
    if (existing.has(name)) continue;
    try { await rename(join(holdDir, name), join(active, name)); } catch { /* 跳过 */ }
  }
  invalidate();
}

// ── 空会话清理 ───────────────────────────────────────────
async function scanSessions() {
  const root = join(homedir(), ".dsh", "sessions");
  const cacheDir = join(homedir(), ".dsh", "storages", "session_projcache", "sessions");
  const titles = await sessionTitles();
  const out = [];
  let folders = [];
  try {
    folders = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return out;
  }
  for (const folder of folders) {
    let entries = [];
    try {
      entries = (await readdir(join(root, folder), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.startsWith("session-")) continue;
      let bytes = 0;
      try {
        for (const file of await readdir(join(root, folder, name))) {
          try { bytes += (await stat(join(root, folder, name, file))).size; } catch { /* 跳过 */ }
        }
      } catch {
        continue;
      }
      let turns = null;
      let title = titles.get("dsh-" + name.replace(/^session-/, "")) || "";
      try {
        const doc = JSON.parse(await readFile(join(cacheDir, name + ".json"), "utf8"));
        turns = doc?.record?.rows?.sessionStats?.val?.turns ?? null;
        title = doc?.record?.rows?.title?.val || title;
      } catch {
        // 没有缓存
      }
      out.push({ sessionId: name, folder, bytes, turns, title });
    }
  }
  return out;
}

function looksEmpty(session) {
  const named = typeof session.title === "string" && session.title.trim() !== "" && session.title.trim() !== "未命名";
  return !named && session.bytes < 4096 && (session.turns === null || session.turns === 0);
}

async function emptySessions() {
  const all = await scanSessions();
  return all.filter(looksEmpty).sort((a, b) => b.bytes - a.bytes);
}

async function deleteEmpty(ids, guard = true) {
  const trash = join(homedir(), ".dsh", "trash-sessions");
  await mkdir(trash, { recursive: true });
  const all = await scanSessions();
  const byId = new Map(all.map((s) => [s.sessionId, s]));
  const removed = [];
  const refused = [];
  for (const id of ids) {
    const session = byId.get(id);
    if (!session || (guard && !looksEmpty(session))) { refused.push(id); continue; }
    try {
      await rename(join(homedir(), ".dsh", "sessions", session.folder, id), join(trash, id));
    } catch {
      refused.push(id);
      continue;
    }
    try { await (await import("node:fs/promises")).rm(join(homedir(), ".dsh", "storages", "session_projcache", "sessions", id + ".json"), { force: true }); } catch { /* 忽略 */ }
    removed.push(id);
  }
  try {
    const path = join(homedir(), ".dsh", "storages", "workspace.json");
    const doc = JSON.parse(await readFile(path, "utf8"));
    const strip = (node) => {
      if (!node || typeof node !== "object") return;
      for (const key of ["sessionIds", "archivedSessionIds", "pinnedSessionIds"]) {
        if (Array.isArray(node[key])) node[key] = node[key].filter((id) => !removed.includes(id));
      }
      for (const value of Object.values(node)) strip(value);
    };
    strip(doc);
    await (await import("node:fs/promises")).writeFile(path, JSON.stringify(doc, null, 2), "utf8");
  } catch {
    // 索引改不动不影响删除本身
  }
  invalidate();
  return { removed, refused, trash };
}

// ── 自动修复留下的会话：记录 + 一键清理 ───────────────────
const FIX_LOG = join(ovHome(), "memory-box-fix-sessions.json");

async function recordFixSession(sessionId) {
  try {
    let ids = [];
    try {
      const raw = JSON.parse(await readFile(FIX_LOG, "utf8"));
      if (Array.isArray(raw?.ids)) ids = raw.ids.filter((x) => typeof x === "string");
    } catch { /* 首次 */ }
    if (!ids.includes(sessionId)) ids.push(sessionId);
    await mkdir(ovHome(), { recursive: true });
    await writeFile(FIX_LOG, JSON.stringify({ ids }), "utf8");
  } catch { /* 记录失败不影响修复 */ }
}

async function cleanupFixSessions() {
  let ids = [];
  try {
    const raw = JSON.parse(await readFile(FIX_LOG, "utf8"));
    if (Array.isArray(raw?.ids)) ids = raw.ids.filter((x) => typeof x === "string");
  } catch { /* 没有记录 */ }
  // 除了登记过的修复会话，再顺带清掉“未命名 + 0 轮”的空会话（有内容的一律不动）
  const empties = (await emptySessions()).map((x) => x.sessionId);
  for (const id of empties) if (!ids.includes(id)) ids.push(id);
  if (ids.length === 0) return { removed: [], refused: [], none: true };
  const result = await deleteEmpty(ids, false);
  try { await writeFile(FIX_LOG, JSON.stringify({ ids: [] }), "utf8"); } catch { /* 忽略 */ }
  return result;
}
const json = (body) => Response.json(body, { headers: { "cache-control": "no-store" } });
const fail = (code, message) => json({ ok: false, error: { code, message } });

async function readBody(request) {
  try { return await request.json(); } catch { return {}; }
}

export function apply(ctx) {
  ctxRef = ctx;
  restoreHold().catch(() => {});

  const route = (path, handler) => {
    const connection = ctx.get("connection");
    const register = connection?.fetch?.register?.bind(connection.fetch);
    if (typeof register !== "function") {
      ctx.logger?.warn?.("[memory-box] connection.fetch.register unavailable");
      return;
    }
    ctx.effect(() => register({ path, methods: ["POST"], requestBody: "buffered", fetch: handler }), `memory-box: ${path}`);
  };

  const payload = async () => ({ ...(await state()), server: await serverHealth() });
  const fresh = async () => ({ ...(await collect()), server: await serverHealth() });

  route("/api/memory-box/state", async () => {
    try { return json({ ok: true, value: await payload() }); }
    catch (error) { return fail("state", error instanceof Error ? error.message : String(error)); }
  });

  route("/api/memory-box/action", async (request) => {
    const body = await readBody(request);
    try {
      const result = await act(body.file, String(body.action || ""));
      invalidate();
      if (!result.ok) return fail("action", result.message || "操作失败");
      return json({ ok: true, value: await fresh() });
    } catch (error) {
      return fail("action", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/toggle", async (request) => {
    const body = await readBody(request);
    try {
      if (body.paused === true) await pause();
      else if (body.paused === false) await resume();
      else return fail("bad-request", "paused must be boolean");
      invalidate();
      return json({ ok: true, value: await fresh() });
    } catch (error) {
      return fail("toggle", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/clear-imported", async () => {
    await loadStore();
    store.records = [];
    store.clearedBefore = Date.now();
    scheduleSave();
    invalidate();
    return json({ ok: true, value: await payload() });
  });

  route("/api/memory-box/replay", async (request) => {
    const body = await readBody(request);
    try {
      const result = await replayBatch(body.limit ?? 100);
      return json({ ok: true, value: { ...result, state: await fresh() } });
    } catch (error) {
      return fail("replay", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/empty-sessions", async () => {
    try { return json({ ok: true, value: { sessions: await emptySessions() } }); }
    catch (error) { return fail("empty-sessions", error instanceof Error ? error.message : String(error)); }
  });

  route("/api/memory-box/delete-empty", async (request) => {
    const body = await readBody(request);
    try {
      const ids = Array.isArray(body.sessionIds) ? body.sessionIds.filter((v) => typeof v === "string") : [];
      if (ids.length === 0) return fail("bad-request", "没有指定会话");
      return json({ ok: true, value: await deleteEmpty(ids) });
    } catch (error) {
      return fail("delete-empty", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/open", async (request) => {
    const body = await readBody(request);
    try {
      const target = String(body.path || "");
      const allowed = [ovHome(), rootDir(), (await defaultWorkspace()).path].filter(Boolean);
      if (!target || !allowed.some((prefix) => target.toLowerCase().startsWith(prefix.toLowerCase()))) {
        return fail("open", "只允许打开记忆服务与队列相关目录");
      }
      const isFile = await stat(target).then((s) => s.isFile()).catch(() => false);
      const runnable = isFile && /\.(cmd|bat|exe|ps1)$/i.test(target);
      if (runnable) {
        const child = spawn("cmd.exe", ["/c", "start", "", target], { detached: true, stdio: "ignore", windowsHide: true });
        child.unref();
        return json({ ok: true, value: { ran: target } });
      }
      const location = isFile ? target.slice(0, Math.max(0, target.lastIndexOf("\\"))) || target : target;
      const child = spawn("explorer.exe", [location], { detached: true, stdio: "ignore" });
      child.unref();
      return json({ ok: true, value: { opened: location } });
    } catch (error) {
      return fail("open", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/cleanup-fix", async () => {
    try {
      return json({ ok: true, value: await cleanupFixSessions() });
    } catch (error) {
      return fail("cleanup-fix", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/register-fix", async (request) => {
    const body = await readBody(request);
    const id = String(body.sessionId || "");
    if (!/^session-[\w-]{8,}$/.test(id)) return fail("bad-request", "sessionId 无效");
    await recordFixSession(id);
    return json({ ok: true, value: { sessionId: id } });
  });

  route("/api/memory-box/diagnose", async () => {
    try {
      return json({ ok: true, value: await diagnose() });
    } catch (error) {
      return fail("diagnose", error instanceof Error ? error.message : String(error));
    }
  });

  route("/api/memory-box/autofix", async () => {
    try {
      const result = await autoFix();
      if (!result.ok) return fail("autofix", result.message || "自动修复未能启动");
      return json({ ok: true, value: result });
    } catch (error) {
      return fail("autofix", error instanceof Error ? error.message : String(error));
    }
  });
}

export const __debug = { collect, act, pause, resume, diagnose, emptySessions, deleteEmpty, replayBatch, autoFix, apply };
