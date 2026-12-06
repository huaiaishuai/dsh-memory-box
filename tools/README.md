# memory_box.py — 跨 Agent 命令行工具

OpenViking 记忆写入队列的查看与控制，**不依赖 DSH**，只依赖 Python 3.8+ 标准库。

## 为什么需要它

DSH 里的“Memory Box”是图形面板，只能在 DSH 里跑。
但在 Codex / Trae / Claude Code / WorkBuddy 等 Agent 里，你同样可以操作这个队列——
用这个脚本就够了。它和面板读写的是**同一批文件、同一个 OpenViking 接口**。

## 快速开始

```bash
python memory_box.py status        # 队列总览 + 服务状态
python memory_box.py list          # 看条目
python memory_box.py replay        # 手动补写 100 条
python memory_box.py diagnose      # 服务诊断
```

任何命令加 `--json` 输出机器可读结果。

## 命令一览

| 命令 | 作用 |
|---|---|
| `status` | 待写/写入中/已关闭/已清理条数，按会话分布，服务状态，暂停开关 |
| `list [--state] [--session] [--limit]` | 列条目：文件名、会话、类型、时间、内容摘要 |
| `hold <file...>` | 关闭：这次不写，下次启动自动放回 |
| `discard <file...>` | 清理：不写这一条，可 `restore` 找回 |
| `restore <file...>` | 把 关闭/清理 的条目放回队列 |
| `pause` / `resume` | 整体暂停 / 恢复写入 |
| `replay [--limit 100]` | 手动补写到记忆库（服务在线时才有用） |
| `diagnose` | 健康状态、配置路径、日志末尾 |

## 安全

- 只移动文件，不删除；
- `replay` 写入成功才移除队列文件；
- 暂停是全局的，恢复后按顺序补写。

## 路径

默认读 `~/.openviking/`；可用 `OPENVIKING_HOME`、`OPENVIKING_PENDING_DIR` 覆盖。
