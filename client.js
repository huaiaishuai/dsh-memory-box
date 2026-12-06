window.__ModuleLoader__.load({
  id: "memory-box",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    const LEFT = false;
    const POLL_MS = 2000;
    const BASE = "/api/memory-box";

    const C = {
      text: "var(--dsw-alias-text-primary, #1f2329)",
      muted: "var(--dsw-alias-text-secondary, #6b7280)",
      border: "var(--dsw-alias-border-secondary, rgba(127,127,127,.28))",
      panel: "var(--dsw-alias-bg-primary, #ffffff)",
      ok: "#1a9d5a",
      warn: "#c98a00",
      bad: "#d64545",
      info: "#247bbf",
    };

    const short = (id) => {
      if (typeof id !== "string") return "(未知)";
      const v = id.replace(/^dsh-session-/, "").replace(/^dsh-/, "");
      return v.length > 10 ? v.slice(0, 8) + "…" : v;
    };
    const ago = (ms) => {
      if (!ms) return "时间未知";
      const d = Date.now() - ms;
      if (d < 60000) return "刚刚";
      const m = Math.floor(d / 60000);
      if (m < 60) return m + " 分钟前";
      const hrs = Math.floor(m / 60);
      if (hrs < 24) return hrs + " 小时前";
      return Math.floor(hrs / 24) + " 天前";
    };
    const secs = (ms) => {
      if (!ms) return "0 秒";
      const s = Math.max(0, (Date.now() - ms) / 1000);
      return s < 60 ? Math.round(s) + " 秒" : Math.floor(s / 60) + " 分 " + Math.round(s % 60) + " 秒";
    };
    const size = (b) => {
      if (!b) return "0 B";
      if (b < 1024) return b + " B";
      if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
      return (b / 1048576).toFixed(1) + " MB";
    };

    const TIPS = {
      plugin: "【Memory Box】\n\n它是 OpenViking 记忆的“传送带看板”：你和 AI 的对话会被切成一条条内容，排队写进记忆库；这个面板让你看到队列、控制队列。\n\n• 顶部：本轮进度、已导入 / 已排队数量、服务在线状态\n• 已排队：每条可【保留】【关闭】【清理】\n• 已关闭 / 已清理：点开都能【恢复】\n• 已导入：本次写成功的记录，点“清空”只清记录，不删记忆\n• 补写 100 条：OpenViking 卡住时手动推一批\n• 右上开关：整体暂停 / 恢复写入\n• 服务离线：点红字看原因、日志、手动步骤，可一键自动修复",
      keep: "保留：放回队列，按顺序自动写入记忆库。\n就是“什么都不做”——这条会和其他条目一起排队，轮到它时后台写入。",
      hold: "关闭：这次先不写。\n条目会移出队列暂存，DSH 下次启动时自动放回队列并继续录入。\n想反悔：在下面的「已关闭」分区点【恢复】，立刻放回队列。",
      discard: "清理：移出队列，不再写入记忆库。\n文件会挪到 discard 暂存目录保留（不参与写入）。\n想反悔：在下面的「已清理」分区点【恢复】，立刻放回队列。",
      restore: "恢复：把这个条目放回“已排队”，按顺序继续写入记忆库。",
      progress: "进度 = 本次 DSH 运行期间已写入的条数 ÷（已写入 + 导入中 + 已排队）。服务离线时进度不会动。",
    };

    function Tip({ text }) {
      const [pos, setPos] = React.useState(null);
      return h("span", {
        style: { position: "relative", display: "inline-flex", verticalAlign: "middle" },
        onMouseEnter: (event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const width = 270;
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
          const above = rect.top > 190;
          setPos({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
        },
        onMouseLeave: () => setPos(null),
      },
        h("span", {
          style: {
            width: 13, height: 13, borderRadius: 999, border: "1px solid " + C.border,
            color: "#9aa3ad", fontSize: 9, lineHeight: "11px",
            display: "inline-flex", alignItems: "center", justifyContent: "center",
            cursor: "help", userSelect: "none", marginLeft: 3,
          },
        }, "!"),
        pos && h("div", {
          style: {
            position: "fixed", zIndex: 9999, left: pos.left,
            top: pos.above ? undefined : pos.top,
            bottom: pos.above ? window.innerHeight - pos.top : undefined,
            width: 270, padding: "8px 10px", borderRadius: 8,
            background: "rgba(24,28,34,.96)", color: "#eef2f6",
            fontSize: 11.5, lineHeight: 1.55, whiteSpace: "pre-wrap",
            boxShadow: "0 8px 24px rgba(0,0,0,.28)", pointerEvents: "none",
          },
        }, text),
      );
    }

    function Action({ label, color, onClick, disabled }) {
      const [hover, setHover] = React.useState(false);
      return h("button", {
        type: "button",
        disabled,
        onClick: (e) => { e.stopPropagation(); onClick(); },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        style: {
          border: "1px solid " + (hover ? color : C.border),
          color, background: hover ? "rgba(127,127,127,.10)" : "transparent",
          borderRadius: 6, padding: "1px 7px", fontSize: 11.5,
          cursor: disabled ? "default" : "pointer", lineHeight: "18px",
          opacity: disabled ? 0.5 : 1,
        },
      }, label);
    }

    function Section({ id, title, count, children, action, open, onToggle }) {
      return h("div", { id: "dsh-mq-sec-" + id, style: { padding: "2px 0 4px" } },
        h("div", {
          onClick: onToggle,
          title: open ? "收起" : "展开",
          style: { display: "flex", alignItems: "center", gap: 6, padding: "4px 0 2px", fontSize: 11.5, fontWeight: 700, color: C.text, cursor: "pointer", userSelect: "none" },
        },
          h("span", { style: { color: C.muted, fontWeight: 400, width: 10 } }, open ? "▾" : "▸"),
          h("span", null, title),
          h("span", { style: { color: C.muted, fontWeight: 400 } }, "(" + count + ")"),
          h("span", { style: { flex: 1 } }),
          action && h("span", { onClick: (e) => e.stopPropagation() }, action),
        ),
        open && children,
      );
    }

    function Title({ item }) {
      const text = item.title || short(item.sessionId) || "写入记录";
      return h("span", {
        style: { fontWeight: 600, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 165 },
        title: item.title ? item.title + " (" + item.sessionId + ")" : item.sessionId || "写入记录",
      }, text);
    }

    function QueuedRow({ item, onAction }) {
      const badge = item.state === "paused" ? "已暂停" : "排队中";
      return h("div", { style: { borderTop: "1px solid " + C.border, padding: "6px 0", display: "flex", flexDirection: "column", gap: 3 } },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 } },
          h(Title, { item }),
          h("span", { style: { color: C.warn, fontSize: 10.5 } }, badge),
          h("span", { style: { flex: 1 } }),
          h("span", { style: { color: C.muted, fontSize: 10.5 } }, item.type + " · " + ago(item.createdAt)),
        ),
        item.preview && h("div", {
          style: {
            color: C.muted, fontSize: 11, lineHeight: 1.45,
            display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical",
            overflow: "hidden", wordBreak: "break-word",
          },
        }, item.preview),
        h("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, flexWrap: "wrap" } },
          h(Action, { label: "保留", color: C.ok, onClick: () => onAction(item.name, "keep") }),
          h(Tip, { text: TIPS.keep }),
          h(Action, { label: "关闭", color: C.warn, onClick: () => onAction(item.name, "hold") }),
          h(Tip, { text: TIPS.hold }),
          h(Action, { label: "清理", color: C.bad, onClick: () => onAction(item.name, "discard") }),
          h(Tip, { text: TIPS.discard }),
          item.retries > 0 && h("span", { style: { color: C.warn, fontSize: 10.5, marginLeft: "auto" } }, "重试 " + item.retries),
        ),
      );
    }

    function ProcessingRow({ item }) {
      return h("div", { style: { borderTop: "1px solid " + C.border, padding: "6px 0", display: "flex", flexDirection: "column", gap: 4 } },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 } },
          h(Title, { item }),
          h("span", { style: { color: C.info, fontSize: 10.5 } }, "导入中"),
          h("span", { style: { flex: 1 } }),
          h("span", { style: { color: C.muted, fontSize: 10.5 } }, "已用 " + secs(item.startedAt)),
        ),
        h("div", { style: { position: "relative", height: 4, borderRadius: 999, overflow: "hidden", background: "rgba(127,127,127,.18)" } },
          h("div", {
            className: "dsh-mq-bar",
            style: {
              position: "absolute", top: 0, bottom: 0, width: "40%", borderRadius: 999,
              background: "linear-gradient(90deg, rgba(36,123,191,.25), " + C.info + ", rgba(36,123,191,.25))",
            },
          }),
        ),
        item.preview && h("div", {
          style: {
            color: C.muted, fontSize: 11, lineHeight: 1.45,
            display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical",
            overflow: "hidden", wordBreak: "break-word",
          },
        }, item.preview),
      );
    }

    function SideRow({ item, onRestore, tone }) {
      return h("div", { style: { borderTop: "1px solid " + C.border, padding: "5px 0", display: "flex", flexDirection: "column", gap: 2 } },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 } },
          h(Title, { item }),
          h("span", { style: { color: tone, fontSize: 10.5 } }, item.state === "hold" ? "已关闭" : "已清理"),
          h("span", { style: { flex: 1 } }),
          h("span", { style: { color: C.muted, fontSize: 10.5 } }, item.type + " · " + ago(item.createdAt)),
          h(Action, { label: "恢复", color: C.ok, onClick: () => onRestore(item.name) }),
          h(Tip, { text: TIPS.restore }),
        ),
        item.preview && h("div", {
          style: {
            color: C.muted, fontSize: 10.5, lineHeight: 1.4,
            display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical",
            overflow: "hidden", wordBreak: "break-word",
          },
        }, item.preview),
      );
    }

    function ImportedRow({ item }) {
      const [open, setOpen] = React.useState(false);
      const rows = [
        ["会话", item.title || item.sessionId || "（未知会话）"],
        ["会话 ID", item.sessionId || "-"],
        ["写入时间", item.importedAt ? new Date(item.importedAt).toLocaleString() : "-"],
      ];
      if (item.name) rows.push(["队列文件", item.name]);
      return h("div", { style: { borderTop: "1px solid " + C.border } },
        h("div", {
          role: "button",
          onClick: () => setOpen(!open),
          style: { padding: "6px 0", display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, cursor: "pointer" },
        },
          h("span", { style: { color: C.ok } }, "✓"),
          h("span", { style: { color: C.muted, fontSize: 10 } }, open ? "▾" : "▸"),
          h(Title, { item }),
          h("span", { style: { flex: 1 } }),
          h("span", { style: { color: C.muted, fontSize: 10.5 } }, item.type + " · " + ago(item.importedAt)),
        ),
        open && h("div", { style: { padding: "0 0 8px 24px", display: "flex", flexDirection: "column", gap: 3, fontSize: 10.5 } },
          rows.map(([k, v]) => h("div", { key: k, style: { display: "flex", gap: 6 } },
            h("span", { style: { color: C.muted, minWidth: 54 } }, k),
            h("span", { style: { color: C.text, flex: 1, wordBreak: "break-all" } }, String(v)),
          )),
          h("div", { style: { marginTop: 3, color: C.muted, lineHeight: 1.55, whiteSpace: "pre-wrap", wordBreak: "break-word" } },
            item.preview
              ? item.preview
              : item.sessionId
                ? "这条是历史补录：内容已写入记忆库，队列文件已被 OpenViking 删除，所以没有摘要。可在记忆库里按会话标题查看。"
                : "这条记录来自 OpenViking 的服务日志：写入已确认成功（HTTP 2xx），但没有捕获到对应的队列文件，所以看不到内容摘要。",
          ),
        ),
      );
    }

    function PathText({ text, onOpen }) {
      const re = /([A-Za-z]:\\[^\s，。；、（）【】「」《》()"'<>|*?]+)/g;
      const parts = [];
      let last = 0;
      let m;
      while ((m = re.exec(text))) {
        if (m.index > last) parts.push(text.slice(last, m.index));
        const target = m[1];
        parts.push(h("span", {
          key: "p" + m.index,
          onClick: (e) => { e.stopPropagation(); onOpen(target); },
          title: "点击打开所在位置",
          style: { color: C.info, cursor: "pointer", textDecoration: "underline dotted" },
        }, target));
        last = m.index + target.length;
      }
      if (last < text.length) parts.push(text.slice(last));
      return h("span", null, parts);
    }

    function Diagnosis({ data, onFix, fixing, result, onOpen, progress, onCopy, onCleanup }) {
      const [expanded, setExpanded] = React.useState(false);
      return h("div", {
        style: {
          margin: "0 0 8px", padding: "8px 10px", borderRadius: 8,
          border: "1px solid rgba(214,69,69,.35)", background: "rgba(214,69,69,.06)",
          fontSize: 11.5, lineHeight: 1.55, color: C.text,
        },
      },
        h("div", { style: { fontWeight: 700, color: data.up ? C.ok : C.bad, marginBottom: 3 } },
          "服务状态 · " + (data.up ? "正常" : "离线")),
        h("div", { style: { marginBottom: 4 } }, data.headline || ""),
        expanded && data.detail?.filter(Boolean).length > 0 && h("div", { style: { color: C.muted, whiteSpace: "pre-wrap", marginBottom: 4 } },
          data.detail.filter(Boolean).map((line, i) => h("div", { key: i }, h(PathText, { text: line, onOpen })))),
        expanded && data.steps?.length > 0 && h("div", { style: { marginBottom: 6 } },
          h("div", { style: { fontWeight: 600, marginBottom: 2 } }, "你可以这样手动解决："),
          ...data.steps.map((s, i) => h("div", { key: i, style: { color: C.muted } },
            (i + 1) + ". ", h(PathText, { text: s, onOpen }))),
        ),
        h("button", {
          type: "button", onClick: () => setExpanded((v) => !v),
          style: { border: "none", background: "transparent", color: C.info, cursor: "pointer", fontSize: 11, padding: "0 0 4px" },
        }, expanded ? "收起详情 ▴" : "展开详情（原因 / 日志 / 手动步骤）▾"),
        progress,
        h("div", { style: { display: "flex", gap: 8, alignItems: "center", marginTop: 4, flexWrap: "wrap" } },
          h("button", {
            type: "button", disabled: fixing,
            onClick: onFix,
            style: {
              border: "1px solid " + C.bad, background: "rgba(214,69,69,.12)", color: C.bad,
              borderRadius: 6, padding: "3px 10px", fontSize: 11.5, cursor: fixing ? "default" : "pointer",
            },
          }, fixing ? "修复进行中…" : "自动修复"),
          h(Tip, { text: "自动修复会：在默认工作区新建一个会话，把诊断结果和修复要求直接发给 harness，由它自己排查并修好服务。下面会显示进度，修好后这里会自动变成“服务在线”。" }),
          h("button", {
            type: "button", onClick: onCopy,
            style: { border: "1px solid " + C.border, background: "transparent", color: C.muted, borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" },
          }, "复制修复指令"),
          h("button", {
            type: "button", onClick: onCleanup,
            style: { border: "1px solid " + C.border, background: "transparent", color: C.muted, borderRadius: 6, padding: "3px 8px", fontSize: 11, cursor: "pointer" },
          }, "清理修复痕迹"),
          h(Tip, { text: "只删「自动修复」自己新建的那个修复会话：移到 .dsh\\trash-sessions（可找回），再从工作区列表移除。\n\n你自己的会话、分组、记忆、队列条目一律不碰——它只认自动修复时登记过的那几个会话 id，没有登记的一个都不会动。" }),
        ),
        result && h("div", { style: { marginTop: 6, color: result.ok ? C.ok : C.bad, whiteSpace: "pre-wrap" } }, result.text),
      );
    }

    class Boundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error };
      }
      componentDidCatch(error) {
        try { console.error("[memory-box] render error", error); } catch { /* 忽略 */ }
      }
      render() {
        if (this.state.error) {
          const message = String((this.state.error && this.state.error.message) || this.state.error);
          return h("div", {
            style: {
              position: "fixed", bottom: 56, right: 14, width: 320, padding: "10px 12px", zIndex: 2147483000,
              borderRadius: 10, border: "1px solid #d64545", background: "#fff", color: "#222",
              boxShadow: "0 8px 24px rgba(0,0,0,.18)", fontSize: 11.5, lineHeight: 1.5,
            },
          },
            h("div", { style: { fontWeight: 700, color: "#d64545", marginBottom: 4 } }, "Memory Box 面板出错"),
            h("div", { style: { color: "#666", wordBreak: "break-word", marginBottom: 6 } }, message),
            h("div", { style: { display: "flex", gap: 8 } },
              h("button", { type: "button", onClick: () => this.setState({ error: null }), style: { cursor: "pointer" } }, "重试"),
              h("button", { type: "button", onClick: () => location.reload(), style: { cursor: "pointer" } }, "刷新页面"),
            ),
          );
        }
        return this.props.children;
      }
    }

    function Panel({ getRemote }) {
      const [state, setState] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [open, setOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [diag, setDiag] = React.useState(null);
      const [diagLoading, setDiagLoading] = React.useState(false);
      const [fixing, setFixing] = React.useState(false);
      const [fixPhase, setFixPhase] = React.useState("idle"); // idle | starting | waiting | ok | fail
      const [fixElapsed, setFixElapsed] = React.useState(0);
      const [fixResult, setFixResult] = React.useState(null);
      const [empties, setEmpties] = React.useState(null);
      const [empBusy, setEmpBusy] = React.useState(false);
      const [replaying, setReplaying] = React.useState(false);
      const [replayMsg, setReplayMsg] = React.useState(null);
      const [openMap, setOpenMap] = React.useState({ queued: false, hold: false, discard: false, imported: false, empty: false });
      const [toast, setToast] = React.useState(null);
      const toastTimer = React.useRef(null);
      const flash = (text) => {
        setToast(text);
        clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 3500);
      };
      const toggleSection = (key) => setOpenMap((map) => ({ ...map, [key]: !map[key] }));
      const jumpTo = (key) => {
        setOpenMap((map) => ({ ...map, [key]: true }));
        setTimeout(() => {
          const el = document.getElementById("dsh-mq-sec-" + key);
          if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start", behavior: "smooth" });
        }, 30);
      };
      const scrollRef = React.useRef(null);
      const [, forceTick] = React.useState(0);

      const load = React.useCallback(async () => {
        try {
          const r = await fetch(BASE + "/state", { method: "POST" });
          const body = await r.json();
          if (body.ok) {
            setState(body.value);
            setError(null);
            // 服务已恢复：把之前缓存的“离线”诊断卡片收掉，避免红卡片和“服务在线”打架
            if (body.value?.server?.up) setDiag((old) => (old && !old.up ? null : old));
          } else setError(body.error?.message || "读取失败");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }, []);

      React.useEffect(() => {
        let alive = true;
        load();
        const t = setInterval(() => { if (alive) load(); }, POLL_MS);
        const t2 = setInterval(() => { if (alive) forceTick((n) => n + 1); }, 1000);
        return () => { alive = false; clearInterval(t); clearInterval(t2); };
      }, [load]);

      const send = async (path, body) => {
        setBusy(true);
        try {
          const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
          const doc = await r.json();
          if (doc.ok) {
            setState(doc.value); setError(null);
            if (path === "/action") {
              const label = { keep: "保留", hold: "关闭", discard: "清理", restore: "恢复" }[body?.action] || "操作";
              flash("已" + label + " 1 条");
            }
            return doc.value;
          }
          setError(doc.error?.message || "操作失败");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
        return null;
      };

      const openDiagnosis = async () => {
        if (diagLoading) return;
        setDiagLoading(true);
        try {
          const r = await fetch(BASE + "/diagnose", { method: "POST" });
          const doc = await r.json();
          if (doc.ok) { setDiag(doc.value); setFixResult(null); }
          else setError(doc.error?.message || "诊断失败");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setDiagLoading(false);
          setOpen(true);
        }
      };

      const openPath = async (target) => {
        try {
          const r = await fetch(BASE + "/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: target }) });
          const doc = await r.json();
          if (!doc.ok) setError(doc.error?.message || "打不开这个位置");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      };

      const copyPrompt = async () => {
        try {
          await navigator.clipboard.writeText(diag?.prompt || "");
          setFixResult({ ok: true, text: "修复指令已复制，可以粘贴到任意一个新会话里让 harness 执行。" });
        } catch (e) {
          setError("复制失败：" + (e instanceof Error ? e.message : String(e)));
        }
      };

      const loadEmpty = async () => {
        setEmpBusy(true);
        try {
          const r = await fetch(BASE + "/empty-sessions", { method: "POST" });
          const doc = await r.json();
          if (doc.ok) setEmpties(doc.value.sessions);
          else setError(doc.error?.message || "扫描失败");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setEmpBusy(false);
        }
      };

      const deleteEmpty = async (id) => {
        if (!window.confirm("删除这个空会话？\n它会移到 .dsh\\trash-sessions 里（可以手动找回），不会动有内容的会话。")) return;
        setEmpBusy(true);
        try {
          const r = await fetch(BASE + "/delete-empty", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionIds: [id] }),
          });
          const doc = await r.json();
          if (doc.ok) { setEmpties((prev) => (prev || []).filter((s) => s.sessionId !== id)); setError(null); }
          else setError(doc.error?.message || "删除失败");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setEmpBusy(false);
        }
      };

      const pollRepair = async (startedAt) => {
        const started = startedAt || Date.now();
        const timer = setInterval(() => setFixElapsed(Math.round((Date.now() - started) / 1000)), 500);
        let stopped = false;
        const stop = () => { stopped = true; clearInterval(timer); };
        const tick = async () => {
          if (stopped) return;
          if (Date.now() - started > 300000) {
            stop();
            setFixPhase("fail");
            setFixResult({ ok: false, text: "等了 5 分钟服务还没上线。修复会话可能还在跑，去左侧会话列表看它；或者点下面的手动步骤自己处理。" });
            return;
          }
          try {
            const r = await fetch(BASE + "/diagnose", { method: "POST" });
            const doc = await r.json();
            if (doc.ok && doc.value.up) {
              stop();
              setDiag(doc.value);
              setFixPhase("ok");
              setFixResult({ ok: true, text: "服务已上线，修复成功（用时 " + Math.round((Date.now() - started) / 1000) + " 秒）。队列会开始自动补写。" });
              load();
              return;
            }
          } catch {
            // 网络抖动，继续等
          }
          setTimeout(tick, 2000);
        };
        setTimeout(tick, 1500);
      };

      const cleanupFix = async () => {
        if (!window.confirm("删除自动修复时新建的会话？\n会话会移到 .dsh\\trash-sessions（可找回），并从工作区列表移除。你自己原有的会话不会被碰。")) return;
        try {
          const r = await fetch(BASE + "/cleanup-fix", { method: "POST" });
          const doc = await r.json();
          const v = doc.value || {};
          if (!doc.ok) throw new Error(doc.error?.message || "清理失败");
          if (v.none) { setToast("没有需要清理的修复会话"); window.alert("没有需要清理的修复会话。\n\n说明：只有用「自动修复」新建过的会话才会被记录并清理。"); return; }
          const removed = (v.removed || []).length;
          setToast("已清理 " + removed + " 个修复会话 · 重启 Harness 后列表更新");
          window.alert(
            "清理完成：已删除 " + removed + " 个自动修复创建的会话（可找回：.dsh\\trash-sessions）。\n\n" +
            "⚠ 重要：左侧列表现在可能还显示着它们，这是界面缓存。\n" +
            "请完全退出 Harness（关掉窗口/托盘退出）再重新打开，列表就会恢复成自动修复之前的样子。\n\n" +
            "你自己的对话和分组没有任何改动。"
          );
          load();
        } catch (e) {
          setToast("清理失败：" + (e instanceof Error ? e.message : String(e)));
        }
      };

      const autoFix = async () => {
        if (fixing) return;
        setFixing(true);
        setFixPhase("starting");
        setFixResult(null);
        setFixElapsed(0);
        try {
          const d = diag || (await (await fetch(BASE + "/diagnose", { method: "POST" })).json()).value;
          if (d?.up) { setFixPhase("ok"); setFixResult({ ok: true, text: "服务状态正常，无需修复。" }); setToast("服务状态正常，无需修复"); return; }
          let remote;
          try { remote = getRemote(); } catch { remote = undefined; }
          if (!remote?.session?.create) {
            const r = await fetch(BASE + "/autofix", { method: "POST" });
            const doc = await r.json();
            if (!doc.ok) throw new Error(doc.error?.message || "后台创建会话失败");
            setFixPhase("waiting");
            setFixResult({ ok: false, text: "已在后台创建会话 " + doc.value.sessionId + " 并发送修复指令，正在等待服务上线…" });
            load();
            pollRepair(Date.now());
            return;
          }
          const created = await remote.session.create(d?.workspaceId ? { workspaceId: d.workspaceId } : { cwd: d?.workspacePath });
          if (!created?.ok) throw new Error(created?.error?.message || "创建修复会话失败");
          const sessionId = created.value.sessionId;
          // 登记给后台，这样「清理修复痕迹」才认得这个会话
          fetch(BASE + "/register-fix", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId }),
          }).catch(() => {});
          const sent = await remote.session.prompt({
            requestId: (crypto?.randomUUID?.() || String(Date.now() + Math.random())),
            sessionId,
            mode: "queue",
            content: [{ type: "text", text: d.prompt }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
          if (!sent?.ok) throw new Error(sent?.error?.message || "把修复指令发给会话失败");
          setFixPhase("waiting");
          setFixResult({ ok: false, text: "已在新会话 " + sessionId + " 里启动修复，正在等待服务上线…（可以在左侧列表点开它看过程）" });
          load();
          pollRepair(Date.now());
        } catch (e) {
          setFixPhase("fail");
          setFixResult({ ok: false, text: "自动修复没能启动：" + (e instanceof Error ? e.message : String(e)) + "\n可以先按上面的手动步骤处理。" });
        } finally {
          setFixing(false);
        }
      };

      const up = state?.server?.up;
      const paused = !!state?.paused;
      const dot = paused ? C.warn : up === undefined ? C.muted : up ? C.ok : C.bad;
      const counts = state?.counts || { queued: 0, processing: 0, imported: 0, hold: 0, discard: 0, total: 0 };
      const percent = state?.progress?.percent ?? 0;
      const anchor = LEFT ? { left: 14 } : { right: 14 };

      const progressNode = (fixPhase === "starting" || fixPhase === "waiting" || fixPhase === "ok" || fixPhase === "fail") && h("div", {
        style: { display: "flex", alignItems: "center", gap: 6, marginTop: 4, fontSize: 11.5, color: fixPhase === "ok" ? C.ok : fixPhase === "fail" ? C.bad : C.info },
      },
        (fixPhase === "starting" || fixPhase === "waiting") && h("span", {
          className: "dsh-mq-spin",
          style: {
            width: 11, height: 11, borderRadius: 999, display: "inline-block",
            border: "2px solid rgba(36,123,191,.25)", borderTopColor: C.info,
          },
        }),
        h("span", null,
          fixPhase === "starting" ? "正在创建修复会话…"
            : fixPhase === "waiting" ? "修复中… 已等待 " + fixElapsed + " 秒（服务上线后自动结束）"
            : fixPhase === "ok" ? "✓ 服务已上线，修复完成"
            : "× 修复未完成"),
      );

      return h("div", { style: { position: "fixed", ...anchor, bottom: 14, zIndex: 60 } },
        h("style", null, "@keyframes dsh-mq-slide { 0% { left: -40%; } 100% { left: 100%; } } .dsh-mq-bar { animation: dsh-mq-slide 1.4s linear infinite; } @keyframes dsh-mq-rotate { to { transform: rotate(360deg); } } .dsh-mq-spin { animation: dsh-mq-rotate 1s linear infinite; }"),

        open && h("div", {
          style: {
            position: "absolute", bottom: 40, ...(LEFT ? { left: 0 } : { right: 0 }),
            width: 390, maxHeight: "64vh", display: "flex", flexDirection: "column",
            background: C.panel, border: "1px solid " + C.border, borderRadius: 10,
            boxShadow: "0 12px 32px rgba(0,0,0,.22)", overflow: "hidden",
          },
        },
          h("div", { style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderBottom: "1px solid " + C.border, fontSize: 12, color: C.text } },
            h("span", { style: { width: 8, height: 8, borderRadius: 999, background: dot, flex: "0 0 auto" } }),
            h("span", { style: { fontWeight: 700 } }, "Memory Box"),
            h(Tip, { text: TIPS.plugin }),
            h("span", { style: { flex: 1 } }),
            h("button", {
              type: "button", role: "switch", "aria-checked": !!state?.paused, disabled: busy,
              onClick: () => send("/toggle", { paused: !state.paused }),
              title: state?.paused
                ? "点一下恢复：重启 OpenViking 服务，把排队的记忆补写进去"
                : "点一下暂停：停掉 OpenViking 服务，新记忆只排队不写入（服务在线时是直写，只有停服务才拦得住）",
              style: {
                border: "1px solid " + C.border, borderRadius: 999,
                background: state?.paused ? "rgba(214,69,69,.12)" : "transparent",
                color: state?.paused ? C.bad : C.muted, fontSize: 11, padding: "2px 8px", cursor: "pointer",
              },
            }, state?.paused ? "已暂停" : "写入中"),
            h("button", {
              type: "button", onClick: () => setOpen(false), title: "收起",
              style: { border: "none", background: "transparent", color: C.muted, cursor: "pointer", fontSize: 14, lineHeight: 1 },
            }, "×"),
          ),

          h("div", { style: { padding: "8px 10px 6px" } },
            h("div", {
              onClick: () => {
                setDiag(null);
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
              },
              title: "点击收起诊断并回到队列列表",
              style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.muted, marginBottom: 4, flexWrap: "wrap", cursor: diag ? "pointer" : "default" },
            },
              h("span", null, "本轮进度 " + percent + "%"),
              h("span", null, "· 已导入 " + counts.imported),
              h("span", null, "· 已排队 " + counts.queued),
              h(Tip, { text: TIPS.progress }),
              h("span", { style: { flex: 1 } }),
              h("span", {
                onClick: paused ? undefined : openDiagnosis,
                title: paused
                  ? "已暂停：OpenViking 服务已停止，新记忆只会排队、不会写入。点右上「已暂停」恢复。"
                  : up ? "服务在线" : "点击查看离线原因和自动修复",
                style: {
                  color: paused ? C.warn : up ? C.ok : C.bad,
                  cursor: paused ? "default" : "pointer",
                  textDecoration: !paused && !up ? "underline dotted" : "none",
                },
              }, paused ? "已暂停 · 服务已停" : up ? "服务在线" : "服务离线"),
            ),
            h("div", { style: { height: 6, borderRadius: 999, background: "rgba(127,127,127,.18)", overflow: "hidden" } },
              h("div", {
                style: {
                  width: Math.max(percent, counts.processing > 0 ? 6 : 0) + "%",
                  height: "100%", borderRadius: 999,
                  background: "linear-gradient(90deg, " + C.info + ", " + C.ok + ")",
                  transition: "width .4s ease",
                },
              }),
            ),
          ),

          h("div", { ref: scrollRef, style: { overflowY: "auto", padding: "0 10px 10px", flex: 1, minHeight: 0 } },
            diag && h(Diagnosis, { data: diag, onFix: autoFix, fixing, result: fixResult, onOpen: openPath, progress: progressNode, onCopy: copyPrompt, onCleanup: cleanupFix }),
            error && h("div", { style: { color: C.bad, fontSize: 11.5, padding: "0 0 6px", whiteSpace: "pre-wrap" } }, error),
            h(Section, { id: "queued", title: "已排队", count: counts.queued, open: openMap.queued, onToggle: () => toggleSection("queued"),
              action: h("button", {
                type: "button", disabled: busy || replaying || counts.queued === 0,
                onClick: async () => {
                  setReplaying(true);
                  setReplayMsg("正在补写 100 条…");
                  try {
                    const r = await fetch(BASE + "/replay", {
                      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 100 }),
                    });
                    const doc = await r.json();
                    if (doc.ok) {
                      setState((prev) => ({ ...(doc.value.state || prev), server: prev?.server }));
                      setReplayMsg("本次补写成功 " + doc.value.ok + " 条" + (doc.value.fail ? "，失败 " + doc.value.fail + (doc.value.lastError ? "（" + doc.value.lastError + "）" : "") : "") + "，剩余 " + doc.value.remaining + " 条");
                    } else setReplayMsg("补写失败：" + (doc.error?.message || "未知错误"));
                  } catch (e) {
                    setReplayMsg("补写失败：" + (e instanceof Error ? e.message : String(e)));
                  } finally { setReplaying(false); }
                },
                style: { border: "1px solid " + C.info, background: "rgba(36,123,191,.08)", color: C.info, borderRadius: 6, padding: "0 8px", fontSize: 11, cursor: "pointer", lineHeight: "18px" },
                title: "手动把 100 条队列写入记忆库（OpenViking 正常只在新会话开始时补写）",
              }, replaying ? "补写中…" : "补写 100 条"),
            },
              replayMsg && h("div", { style: { color: C.muted, fontSize: 10.5, paddingBottom: 3 } }, replayMsg),
              counts.queued === 0
                ? h("div", { style: { color: C.muted, fontSize: 11, padding: "2px 0 4px" } }, "队列是空的。")
                : state.queued.map((item) => h(QueuedRow, { key: item.name, item, onAction: (file, action) => send("/action", { file, action }) })),
              counts.queued > state.queued.length && h("div", { style: { color: C.muted, fontSize: 10.5, paddingTop: 4 } }, "仅显示最近 " + state.queued.length + " 条"),
            ),
            h(Section, {
              id: "hold", title: "已关闭", count: counts.hold, open: openMap.hold, onToggle: () => toggleSection("hold"),
            },
              counts.hold === 0
                ? h("div", { style: { color: C.muted, fontSize: 11, padding: "2px 0 4px" } }, "没有被关闭的条目。")
                : state.hold.map((item) => h(SideRow, { key: item.name, item, tone: C.warn, onRestore: (file) => send("/action", { file, action: "restore" }) })),
            ),
            h(Section, {
              id: "discard", title: "已清理", count: counts.discard, open: openMap.discard, onToggle: () => toggleSection("discard"),
            },
              counts.discard === 0
                ? h("div", { style: { color: C.muted, fontSize: 11, padding: "2px 0 4px" } }, "没有已清理的条目。")
                : state.discard.map((item) => h(SideRow, { key: item.name, item, tone: C.bad, onRestore: (file) => send("/action", { file, action: "restore" }) })),
            ),
            h(Section, {
              id: "imported", title: "已导入", count: counts.imported, open: openMap.imported, onToggle: () => toggleSection("imported"),
              action: h("span", { style: { display: "inline-flex", alignItems: "center" } },
                h("button", {
                  type: "button", disabled: busy || counts.imported === 0,
                  onClick: () => send("/clear-imported"),
                  style: {
                    border: "1px solid " + C.border, background: "transparent", color: C.muted,
                    borderRadius: 6, padding: "0 8px", fontSize: 11, cursor: counts.imported ? "pointer" : "default",
                    lineHeight: "18px", opacity: counts.imported ? 1 : .5,
                  },
                }, "清空"),
                h(Tip, { text: "清空只是把下面这串“已导入记录”清掉，方便你看新记录。\n它不会删除已经写进记忆库的记忆条目，也不会影响排队中的内容——可以放心点。" }),
              ),
            },
              counts.imported === 0
                ? h("div", { style: { color: C.muted, fontSize: 11, padding: "2px 0 4px" } }, "本次还没有写入成功的条目。")
                : state.imported.map((item) => h(ImportedRow, { key: item.base + ":" + item.importedAt, item })),
            ),
          ),

          toast && h("div", { style: { borderTop: "1px solid " + C.border, padding: "3px 10px", fontSize: 10.5, color: C.ok } }, toast),

          h("div", { style: { borderTop: "1px solid " + C.border, padding: "5px 10px", fontSize: 10.5, color: C.muted, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" } },
            h("button", { type: "button", onClick: () => jumpTo("queued"), title: "跳到已排队条目", style: { border: "none", background: "transparent", color: C.text, cursor: "pointer", padding: 0, fontSize: 10.5 } }, "待写 " + counts.total + " 条"),
            h("button", { type: "button", onClick: () => jumpTo("hold"), title: "跳到已关闭条目（可恢复）", style: { border: "none", background: "transparent", color: C.warn, cursor: "pointer", padding: 0, fontSize: 10.5 } }, "已关闭 " + counts.hold),
            h("button", { type: "button", onClick: () => jumpTo("discard"), title: "跳到已清理条目（可恢复）", style: { border: "none", background: "transparent", color: C.bad, cursor: "pointer", padding: 0, fontSize: 10.5 } }, "已清理 " + counts.discard),
            h("button", { type: "button", onClick: () => jumpTo("imported"), title: "跳到本次已导入条目", style: { border: "none", background: "transparent", color: C.muted, cursor: "pointer", padding: 0, fontSize: 10.5 } }, "已导入 " + counts.imported),
            h("span", null, state ? size(state.bytes) : "-"),
            h("span", null, "队列目录 " + (state?.dir ? state.dir.split(/[\\/]/).pop() : "-")),
          ),
        ),

        h("button", {
          type: "button", onClick: () => setOpen((v) => !v),
          title: open ? "收起记忆队列" : "打开记忆队列",
          style: {
            display: "inline-flex", alignItems: "center", gap: 6,
            height: 28, padding: "0 10px", borderRadius: 999,
            border: "1px solid " + C.border, background: C.panel, color: C.text,
            fontSize: 11.5, cursor: "pointer", boxShadow: "0 4px 14px rgba(0,0,0,.16)",
          },
        },
          h("span", { style: { width: 7, height: 7, borderRadius: 999, background: dot } }),
          h("span", null, "Memory Box"),
          h("span", { style: { color: state?.paused ? C.bad : C.muted, fontVariantNumeric: "tabular-nums" } },
            state ? String(counts.queued + counts.processing) : "…"),
        ),
      );
    }

    return {
      inject: ["slots", "remote"],
      apply(ctx) {
        const getRemote = () => {
      // ctx.remote 在未注入时会抛异常，必须包起来；没有 remote 就走后台 /autofix
      try {
        const fromGet = typeof ctx.get === "function" ? ctx.get("remote") : undefined;
        if (fromGet?.session?.create) return fromGet;
      } catch { /* 没有注入 */ }
      try {
        return ctx.remote?.session?.create ? ctx.remote : undefined;
      } catch {
        return undefined;
      }
    };
        ctx.slots.inject("shell.overlay", () =>
          ctx.slots.register({ name: "shell.overlay", id: "memory-box", order: 90 }, (props) => h(Boundary, null, h(Panel, { ...props, getRemote }))),
        );
      },
    };
  },
});
