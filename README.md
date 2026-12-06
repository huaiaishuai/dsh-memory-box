# Memory Box

**OpenViking 记忆写入队列的看板插件（DSH 0.2.x）**

右下角小胶囊实时显示"还有多少条对话内容排队等着写进记忆库"，点开可以：

- 看到按会话归类的待写条目（内容摘要、时间、重试次数）
- 单条 **保留 / 关闭 / 清理**，关错删错都能**恢复**
- 整体 **暂停 / 恢复** 写入
- 服务卡住时 **补写 100 条** 手动推一批
- 服务离线时看 **诊断 + 手动步骤**，或一键让 AI **自动修复**

## 两种用法

| 用法 | 适用 | 入口 |
|---|---|---|
| DSH 图形面板 | DeepSeek Harness 0.2.x | 本目录的插件（右下角胶囊） |
| 命令行 / 技能 | Codex、Trae、Claude Code、WorkBuddy 等任意 Agent | `tools/memory_box.py` + `SKILL.md` |

命令行工具**不依赖 DSH**，只要有 Python 3.8+：

```bash
python tools/memory_box.py status      # 队列总览 + 服务状态
python tools/memory_box.py list        # 看条目
python tools/memory_box.py replay      # 手动补写 100 条
python tools/memory_box.py diagnose    # 服务诊断
```

两种用法读写同一批文件、同一个 OpenViking 接口，可以混用。

## 安装

1. 把本目录放到 DSH profile 的 local-plugins 下：
   `%USERPROFILE%\.dsh\profiles\desktop\local-plugins\memory-box`
2. DSH 左侧「插件」→「添加插件」→ 本地目录 → 选择该目录 → 安装
3. `Ctrl + Shift + R` 刷新页面，右下角出现胶囊

详细说明见 **使用说明.txt**（含全部按钮含义、数据位置、故障排查、接口清单）。

## 前提

- DSH 0.2.x（0.2.2-rc.3 验证）——仅图形面板需要
- 命令行工具只要求 Python 3.8+，与 DSH 无关
- 已安装 OpenViking 记忆插件，且服务可达（默认 `http://127.0.0.1:1933`）

## 版本

0.2.1
