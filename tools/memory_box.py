#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
memory_box.py — OpenViking 记忆写入队列的跨 Agent 命令行工具

不依赖 DSH、不依赖第三方库（纯 Python 3.8+ 标准库），
任何能执行 shell 命令的智能体（Codex、Trae、Claude Code、WorkBuddy…）
都可以用它查看和控制本地记忆写入队列。

数据来源（与 DSH 的 Memory Box 插件完全一致）：
  ~/.openviking/pending           待写入条目（*.json），正在写的为 *.processing
  ~/.openviking/pending.hold      单条“关闭”
  ~/.openviking/pending.discard   单条“清理”
  ~/.openviking/pending.paused    整体暂停时队列被改名到这里
  ~/.openviking/ovcli.conf        {"url": "...", "api_key": "..."}（可选）

原则：只移动文件，绝不删除；replay 成功才会移除已写入的队列文件。
"""

import argparse
import json
import os
import sys

# 让输出在 Windows 控制台、Git Bash、各种 agent 里都保持 UTF-8
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HOME = Path.home()
OV_DIR = Path(os.environ.get("OPENVIKING_HOME", HOME / ".openviking"))
QUEUE = Path(os.environ.get("OPENVIKING_PENDING_DIR", OV_DIR / "pending"))
PAUSED = Path(str(QUEUE) + ".paused")
HOLD = Path(str(QUEUE) + ".hold")
DISCARD = Path(str(QUEUE) + ".discard")
CONF = OV_DIR / "ovcli.conf"
LOG = OV_DIR / "server.log"


# ---------------------------------------------------------------- 基础工具
def read_conf():
    url = "http://127.0.0.1:1933"
    key = ""
    try:
        data = json.loads(CONF.read_text(encoding="utf-8"))
        if isinstance(data.get("url"), str) and data["url"]:
            url = data["url"].rstrip("/")
        if isinstance(data.get("api_key"), str):
            key = data["api_key"]
    except Exception:
        pass
    return url, key


def health(timeout=2.0):
    url, _ = read_conf()
    try:
        with urllib.request.urlopen(url + "/health", timeout=timeout) as resp:
            return {"url": url, "up": 200 <= resp.status < 300, "status": resp.status}
    except Exception as exc:  # noqa: BLE001
        return {"url": url, "up": False, "error": str(exc)}


def names(directory, suffix):
    if not directory.is_dir():
        return []
    return sorted(p.name for p in directory.iterdir() if p.is_file() and p.name.endswith(suffix))


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def entry_meta(path, state):
    data = load(path) or {}
    payload = data.get("payload") or {}
    text = ""
    parts = payload.get("parts")
    if isinstance(parts, list):
        text = " ".join(str(p.get("text", "")) for p in parts if isinstance(p, dict)).strip()
    if not text and isinstance(payload.get("text"), str):
        text = payload["text"]
    text = " ".join(text.split())[:140]
    return {
        "file": path.name,
        "state": state,
        "sessionId": data.get("sessionId", "(unknown)"),
        "type": data.get("type", "unknown"),
        "createdAt": data.get("createdAt") or 0,
        "retries": data.get("retries") or 0,
        "preview": text,
        "bytes": path.stat().st_size if path.exists() else 0,
    }


def all_entries():
    out = []
    for state, directory, suffix in (
        ("queued", QUEUE, ".json"),
        ("processing", QUEUE, ".processing"),
        ("paused", PAUSED, ".json"),
        ("hold", HOLD, ".json"),
        ("discard", DISCARD, ".json"),
    ):
        for name in names(directory, suffix):
            out.append(entry_meta(directory / name, state))
    return out


def human_time(ms):
    if not ms:
        return "-"
    diff = time.time() - ms / 1000.0
    if diff < 60:
        return "刚刚"
    if diff < 3600:
        return "%d 分钟前" % (diff // 60)
    if diff < 86400:
        return "%d 小时前" % (diff // 3600)
    return "%d 天前" % (diff // 86400)


def find(file_name):
    base = os.path.basename(str(file_name))
    if not base or ".." in base:
        return None
    for state, directory, suffix in (
        ("queued", QUEUE, ".json"),
        ("processing", QUEUE, ".processing"),
        ("paused", PAUSED, ".json"),
        ("hold", HOLD, ".json"),
        ("discard", DISCARD, ".json"),
    ):
        candidate = directory / base
        if candidate.exists():
            return state, candidate
        if suffix == ".json" and not base.endswith(".json"):
            candidate = directory / (base + ".json")
            if candidate.exists():
                return state, candidate
    return None


def move_to(path, target_dir):
    target_dir.mkdir(parents=True, exist_ok=True)
    destination = target_dir / path.name
    if destination.exists():
        destination = target_dir / ("%s.%d%s" % (path.stem, int(time.time()), path.suffix))
    path.rename(destination)
    return destination


# ---------------------------------------------------------------- 命令
def cmd_status(args):
    entries = all_entries()
    paused = PAUSED.is_dir()
    per_session = {}
    for item in entries:
        if item["state"] in ("queued", "processing", "paused"):
            row = per_session.setdefault(item["sessionId"], {"sessionId": item["sessionId"], "count": 0, "oldest": None})
            row["count"] += 1
            if item["createdAt"] and (row["oldest"] is None or item["createdAt"] < row["oldest"]):
                row["oldest"] = item["createdAt"]
    counts = {s: sum(1 for e in entries if e["state"] == s) for s in ("queued", "processing", "paused", "hold", "discard")}
    result = {
        "paused": paused,
        "queueDir": str(QUEUE),
        "service": health(),
        "counts": counts,
        "pending": counts["queued"] + counts["processing"] + counts["paused"],
        "sessions": sorted(per_session.values(), key=lambda r: -r["count"]),
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    svc = result["service"]
    print("队列目录：%s" % result["queueDir"])
    print("服务状态：%s（%s）" % ("在线" if svc["up"] else "离线", svc["url"]))
    print("写入开关：%s" % ("已暂停" if paused else "开启"))
    print("待写：%d（排队 %d / 写入中 %d / 暂停区 %d）  已关闭 %d  已清理 %d"
          % (result["pending"], counts["queued"], counts["processing"], counts["paused"], counts["hold"], counts["discard"]))
    if result["sessions"]:
        print("\n按会话：")
        for row in result["sessions"][:20]:
            print("  %-28s %4d 条  最早 %s" % (row["sessionId"][:28], row["count"], human_time(row["oldest"])))
    return 0


def cmd_list(args):
    entries = all_entries()
    if args.state:
        entries = [e for e in entries if e["state"] == args.state]
    if args.session:
        entries = [e for e in entries if args.session in e["sessionId"]]
    entries.sort(key=lambda e: -(e["createdAt"] or 0))
    entries = entries[: args.limit]
    if args.json:
        print(json.dumps(entries, ensure_ascii=False, indent=2))
        return 0
    if not entries:
        print("（没有条目）")
        return 0
    for item in entries:
        print("[%s] %s  %s  %s  %s" % (
            item["state"], item["file"][:16], item["sessionId"][:24], item["type"], human_time(item["createdAt"])))
        if item["preview"]:
            print("        " + item["preview"])
    return 0


def _act(files, action):
    done, missing = [], []
    for name in files:
        found = find(name)
        if not found:
            missing.append(name)
            continue
        state, path = found
        if action == "hold":
            move_to(path, HOLD) if state != "hold" else None
        elif action == "discard":
            move_to(path, DISCARD) if state != "discard" else None
        else:  # restore
            if state in ("hold", "discard"):
                move_to(path, QUEUE)
        done.append(name)
    return done, missing


def cmd_act(args):
    if not args.files:
        print("请给出要操作的条目文件名（可用 list 查看）", file=sys.stderr)
        return 2
    done, missing = _act(args.files, args.action)
    print("已%s %d 条" % ({"hold": "关闭", "discard": "清理", "restore": "恢复"}[args.action], len(done)))
    if missing:
        print("跳过 %d 条（已不在队列，可能刚被写入）：%s" % (len(missing), ", ".join(missing[:5])))
    return 0


def cmd_pause(args):
    if PAUSED.is_dir():
        print("已经是暂停状态")
        return 0
    if QUEUE.is_dir():
        QUEUE.rename(PAUSED)
    else:
        PAUSED.mkdir(parents=True, exist_ok=True)
    QUEUE.mkdir(parents=True, exist_ok=True)
    print("已暂停写入：新内容继续排队，但不会写进记忆库。恢复用 resume。")
    return 0


def cmd_resume(args):
    if not PAUSED.is_dir():
        print("当前没有暂停的队列")
        return 0
    QUEUE.mkdir(parents=True, exist_ok=True)
    existing = set(names(QUEUE, ".json"))
    moved = 0
    for name in names(PAUSED, ".json"):
        if name in existing:
            continue
        (PAUSED / name).rename(QUEUE / name)
        moved += 1
    if not names(PAUSED, ".json"):
        try:
            if not any(PAUSED.iterdir()):
                PAUSED.rmdir()
        except Exception:  # noqa: BLE001
            pass
        print("暂停区已清空")
    print("已恢复写入，搬回 %d 条" % moved)
    return 0


def cmd_replay(args):
    url, key = read_conf()
    if not health()["up"]:
        print("服务离线，无法补写：%s" % url, file=sys.stderr)
        return 1
    limit = max(1, min(200, args.limit))
    names_ = names(QUEUE, ".json")[:limit]
    ok = fail = 0
    last_error = ""
    for name in names_:
        data = load(QUEUE / name)
        if not data:
            continue
        sid = urllib.parse.quote(str(data.get("sessionId", "")), safe="")
        is_commit = data.get("type") == "commitSession"
        endpoint = "/api/v1/sessions/%s/%s" % (sid, "commit" if is_commit else "messages")
        body = json.dumps(data.get("payload") if not is_commit else (data.get("payload") or {}), ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(url + endpoint, data=body, method="POST")
        request.add_header("content-type", "application/json")
        if key:
            request.add_header("authorization", "Bearer " + key)
        try:
            with urllib.request.urlopen(request, timeout=20) as resp:
                if 200 <= resp.status < 300:
                    (QUEUE / name).unlink()
                    ok += 1
                else:
                    fail += 1
                    last_error = "HTTP %d" % resp.status
        except Exception as exc:  # noqa: BLE001
            fail += 1
            last_error = str(exc)
    remaining = len(names(QUEUE, ".json"))
    print("补写成功 %d 条，失败 %d 条%s，剩余 %d 条"
          % (ok, fail, ("（%s）" % last_error) if last_error else "", remaining))
    return 0 if fail == 0 else 1


def cmd_diagnose(args):
    result = {"service": health(), "queueDir": str(QUEUE), "conf": str(CONF), "log": str(LOG)}
    tail = ""
    try:
        lines = [l for l in LOG.read_text(encoding="utf-8", errors="replace").splitlines() if l][-8:]
        tail = "\n".join(l[:200] for l in lines)
    except Exception:
        pass
    result["logTail"] = tail
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    svc = result["service"]
    print("服务：%s（%s）" % ("在线" if svc["up"] else "离线", svc["url"]))
    if not svc["up"]:
        print("原始错误：%s" % svc.get("error", ""))
        print("配置：%s" % CONF)
        print("启动脚本：%s" % (OV_DIR / "start-server.cmd"))
        print("日志：%s" % LOG)
    if tail:
        print("\n日志末尾：\n" + tail)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="memory_box", description="OpenViking 记忆写入队列工具（跨 Agent）")
    parser.add_argument("--json", action="store_true", help="输出 JSON，便于程序解析")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("status", help="队列总览 + 服务状态").set_defaults(func=cmd_status)

    p_list = sub.add_parser("list", help="列出条目")
    p_list.add_argument("--state", choices=["queued", "processing", "paused", "hold", "discard"])
    p_list.add_argument("--session", help="按会话 ID 过滤")
    p_list.add_argument("--limit", type=int, default=20)
    p_list.set_defaults(func=cmd_list)

    for action, helptext in (("hold", "关闭：本次不写，下次启动自动放回"), ("discard", "清理：不写，可恢复"), ("restore", "恢复：放回队列")):
        p_act = sub.add_parser(action, help=helptext)
        p_act.add_argument("files", nargs="*", help="条目文件名（可用 list 查看）")
        p_act.set_defaults(func=cmd_act, action=action)

    sub.add_parser("pause", help="整体暂停写入").set_defaults(func=cmd_pause)
    sub.add_parser("resume", help="恢复写入").set_defaults(func=cmd_resume)

    p_replay = sub.add_parser("replay", help="手动补写 N 条到记忆库")
    p_replay.add_argument("--limit", type=int, default=100)
    p_replay.set_defaults(func=cmd_replay)

    sub.add_parser("diagnose", help="诊断服务与队列").set_defaults(func=cmd_diagnose)

    args = parser.parse_args(argv)
    if not getattr(args, "command", None):
        parser.print_help()
        return 0
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
