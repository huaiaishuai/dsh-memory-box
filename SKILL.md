---
name: memory-box
description: 查看和控制 OpenViking 记忆写入队列（跨 Agent，不依赖 DeepSeek Harness）。当用户问“记忆队列/还有多少条没写进记忆库/记忆写入卡住了/暂停记忆写入/清理某条记忆”时使用；通过本包的 tools/memory_box.py 执行 status、list、hold、discard、restore、pause、resume、replay、diagnose。
---

# Memory Box（记忆队列）

## 这是什么

OpenViking 会把对话内容切成一条条“记忆条目”，先放进本地待写队列，再由后台写进记忆库。
服务不可用时，队列会越积越多，而用户在界面上看不到。本技能让任意能执行命令的
Agent（Codex、Trae、Claude Code、WorkBuddy、豆包等）查看并控制这个队列。

不依赖 DeepSeek Harness，不依赖第三方 Python 库（纯标准库，Python 3.8+）。

## 什么时候用

- “我的记忆队列现在多少条？”“还有多少没写进去？”
- “记忆写入好像卡住了 / 一直不动”
- “暂停记忆写入 / 恢复记忆写入”
- “这条别记 / 把这条扔掉 / 恢复刚才关掉的那条”
- “OpenViking 服务是不是挂了？”

## 怎么用

脚本位置（相对本技能目录）：`tools/memory_box.py`

```bash
# 总览：待写条数、按会话分布、服务状态、写入开关
python tools/memory_box.py status

# 看条目（文件名、会话、类型、时间、内容摘要）
python tools/memory_box.py list --limit 20
python tools/memory_box.py list --session <sessionId 片段>
python tools/memory_box.py list --state queued|processing|hold|discard

# 单条操作（文件名来自 list）
python tools/memory_box.py hold    <文件名>     # 这次不写，下次启动自动放回
python tools/memory_box.py discard <文件名>     # 不写这一条（可恢复）
python tools/memory_box.py restore <文件名>     # 放回队列

# 整体开关
python tools/memory_box.py pause     # 暂停写入：新内容继续排队，但不写进记忆库
python tools/memory_box.py resume    # 恢复并补写

# 手动补写（服务恢复后队列常常不动，用它推一批，默认 100 条）
python tools/memory_box.py replay --limit 100

# 服务诊断（健康状态、配置路径、日志末尾）
python tools/memory_box.py diagnose
```

需要给程序解析时，在任意命令后加 `--json`，例如 `status --json`。

## 输出与判定

- `status` 退出码恒为 0；服务是否在线看输出里的“服务状态”，或 `--json` 里的 `service.up`。
- `replay` 有失败时退出码为 1，并打印最后一条错误。
- `list --json` 返回数组，每项含 `file / state / sessionId / type / createdAt / retries / preview`。

## 安全规则（必须遵守）

1. **只移动、不删除**：`hold`、`discard`、`pause` 都是把文件挪到同级目录，绝不删除内容。
2. `discard` 不是永久销毁：文件在 `pending.discard`，可以用 `restore` 找回。
3. `pause` 是全局的：暂停期间所有会话都不写，恢复后按顺序补写。
4. `replay` 只在写入成功后才会移除队列文件；失败会保留并计入重试。
5. 用户说“删掉记忆”时，要区分：删队列条目用 `discard`；删除已写入记忆库的记忆不在本工具范围，需要 OpenViking 自己的工具。

## 数据位置

```
~/.openviking/pending            待写（*.json，写入中为 *.processing）
~/.openviking/pending.hold       “关闭”的条目
~/.openviking/pending.discard    “清理”的条目
~/.openviking/pending.paused     整体暂停时队列被改名到这里
~/.openviking/ovcli.conf         服务地址与可选 api_key
~/.openviking/server.log         服务日志
```

可用环境变量覆盖：`OPENVIKING_HOME`、`OPENVIKING_PENDING_DIR`。

## 常见判断

- 服务离线：`status` 里 `service.up=false` → 让用户运行 `~/.openviking/start-server.cmd`，看 `server.log` 末尾。
- 服务在线但队列不动：OpenViking 只在新会话开始时补写（每次最多 50 条），用 `replay --limit 100` 手动推。
- 条目“消失”但用户没删：可能刚好被后台写入成功，或 DSH 启动时把 `hold` 自动放回了队列。

## 和 DSH 插件的关系

本包同时包含一个 DSH 插件（`memory-box/`，右下角浮层）。插件只是这套队列的图形界面；
本技能是它的“命令行李”，在**没有 DSH 的 Agent 里**用命令行完成同样的事。
