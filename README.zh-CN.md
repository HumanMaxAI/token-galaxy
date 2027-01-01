# Token Galaxy

[English](README.md) | 简体中文

Token Galaxy 把本机 Claude Code、Codex、DeepSeek Harness、OpenCode、Antigravity（`agy`）、
Gemini CLI 和 Cursor 的 token 用量，生成一个带 **Galaxy** 和 **Insights** 页面的离线自包含 HTML。

![Token Galaxy 独立页面的 Galaxy 视图](docs/screenshot.png)

*演示数据（demo data）：覆盖 12 个月、4 种工具、13 个公开模型名的虚构用量，
由 `tools/make-screenshot.py` 生成并在无窗口浏览器中渲染。*

```sh
python3 -m pip install git+https://github.com/HumanMaxAI/token-galaxy
token-galaxy
```

需要 Python 3.11 或更高版本。仅在 macOS 上测试过；Linux 和 Windows 尚未测试
（not tested yet）。运行时没有第三方依赖，`python3 -m token_galaxy` 等价于
`token-galaxy`。命令会用默认浏览器打开生成的页面，加 `--no-open` 可以不打开。
从 git 地址或本地目录安装时，pip 可能会下载 `setuptools` 用于构建；安装后的
包没有运行时依赖，也不发起网络请求。

## Insights

**Insights** 页面用十块汇总展示同一份用量：四个总数、Top models、Share by
lab、Weekly champions、Model half-lives、Open-weight share、Staying power、
Open-weight cost（提供 DeepSeek 平台导出时出现）、Weekly rhythm 和 How each
tool works。把鼠标悬停或键盘聚焦在任意条形、行或热力图格子上，可以看到精确
数字。

**Weekly champions** 每个自然周（周一到周日）画一根柱子：柱高是该周冠军模型
在该周已记录 token 中的份额，按模型着色并带图例。并列冠军并排显示并各标出份额；
未出现在图例中的模型仍计入分母。空周留空；有记录的零值周显示零标记，与缺失周
区分。当存在多个可用来源而某一周只有单一来源有记录时，该周标出 **One source**。
**Model half-lives** 按区间用量取最高的至多 25 个模型，按首次出现排列，每行是
一个按厂商着色的面积图；GLM 模型使用 Z.ai 紫色（`#9887ef`）并在图例中标记为
**Z.ai**，Kimi 仍归为 **Other**，其他图表保持原有的 lab 分组和颜色；所有行
共享真实自然周时间轴和相同的周份额比例尺（不对齐峰值），未展示模型也计入分母。缺失的模型周留空，有记录的零值有标记，单来源
周用底色列和 **One source** 图例标示。两图都按当前数据范围汇总全部可用来源
（同一来源导出只计一次），并同步出现在插件面板、独立页面和 Insights 整篇 PNG
导出中。

## 保存图片

有数据后，独立页面和 Orca 插件都会在标题栏显示 **Save image** 按钮。它打开
带预览的对话框，完全离线导出当前视图，不额外读取文件，也不发起网络请求。
页面和导出的图片都保留主标题 **Token Galaxy**，副标题统一为 **My State of
AI**（无句号）：

标题栏会在 **Token Galaxy** 旁边用小号灰字显示版本号 `v0.6.2`，独立页面和
Orca 插件的 **Galaxy** 与 **Insights** 两页都能看到；导出的图片只保留主标题
和副标题，不含版本号。

- **Galaxy** 保留当前筛选和图表样式（Tokens / Balanced / Share、By model /
  By agent、Week / Month、Galaxy / Classic、图例隔离）。可选 **Wide**
  （1920 × 1080 px）或 **Square**（1080 × 1080 px）。关闭 **Show total
  tokens** 后，预览和保存的 PNG 都不显示任何总量（统计标题改为模型或工具
  数量）。横版和方版都会在统计标题和日期上方显示 **Token Galaxy** 主标题和
  **My State of AI** 副标题，显示或隐藏总量都不裁切。
- **Insights** 默认导出 **Full page**：一张宽度 1200 CSS px @ 2×（2400 px）、
  高度自适应的长图，从 `Token Galaxy` / `My State of AI` 主副标题到最后一节
  `How each tool works`，包含折到屏外的全部区块、图例和说明（含 Weekly
  champions 与 Model half-lives），去掉页面控件、悬停提示和滚动条。预览支持
  缩放（20%–200%、Fit width、100%）和滚动；无论视口宽度或预览滚动位置，
  导出的都是同一张完整长图。
- **Cancel**（或 Esc、点击遮罩）关闭对话框且不写文件，也不会改变当前页面。
  超过上限（单边 16,384 px 或 64 MP）、PNG 生成失败或保存失败时会明确提示并
  提供 **Retry**，绝不裁剪或静默保存。
- 默认文件名使用点击 **Save PNG** 那一刻的本地日期和当前视图：
  `token-galaxy-by-model-YYYY-MM-DD.png` 或
  `token-galaxy-by-tool-YYYY-MM-DD.png`（Square 在日期前加 `-square`），
  Insights 为 `token-insights-YYYY-MM-DD.png`。同一天再次保存同一视图时默认名
  相同；保存窗口里仍可改名。
- 独立页面的 **Save PNG** 通过临时 blob 链接本地下载；Orca 插件使用 Orca 的
  保存对话框（`files.saveAs`），只需点击，不会给插件清单增加任何权限。

![Token Galaxy Insights 页面演示数据](docs/insights.png)

*演示数据（demo data）：同一份由 `tools/make-screenshot.py` 生成的 12 个月、
13 个模型、4 种工具的合成数据。*

## 数据来源

`token-galaxy` 会自动读取以下本机记录位置：

- **Claude Code**：`$CLAUDE_CONFIG_DIR`（默认 `~/.claude`）、`~/.claude` 以及
  `$XDG_CONFIG_HOME/claude` 下的 `projects/**/*.jsonl`。
- **Codex**：`$CODEX_HOME`（默认 `~/.codex`）下的 `sessions` 和
  `archived_sessions`，包括 `.jsonl` 和 `.jsonl.zst`。
- **DeepSeek Harness**：`~/.dsh` 下的 `sessions`，包括 `.jsonl` 和
  `.jsonl.zstd`。
- **OpenCode**：`$XDG_DATA_HOME/opencode`（默认 `~/.local/share/opencode`）下只读的
  `opencode.db` 和各渠道的 `opencode-*.db`、`$OPENCODE_DB` 指定的数据库，以及改用
  SQLite 之前的 `storage/message/**/*.json`。v1 和 v2 的消息表都会读取；分叉会话、
  v2 导入和复制的数据库里重复的调用只计一次。生成会话标题的调用不计入，因为
  OpenCode 没有记录它用的模型。
- **Antigravity（`agy`）**：`$AGY_HOME`（默认 `~/.gemini/antigravity-cli`）下的
  `brain/*/.system_generated/logs/transcript.jsonl`（缺失时回退到
  `transcript_full.jsonl`）以及只读的 `conversations/*.db`。直接读取
  `conversations/*.db` 可补齐早期（10 月以前）会话、缺失的模型名及未刷盘步骤，
  并按 `response_id` 对重叠步骤和分叉会话去重。
- **Gemini CLI**：`$GEMINI_CLI_HOME`（默认 `~/.gemini`）下的
  `tmp/*/chats/**/*.json`（不含 `logs.json`）和 `tmp/*/chats/**/*.jsonl`；追加式
  `.jsonl` 中重复的消息 ID 会自动去重。

两个可选参数用于读取导出文件：

- `--cursor FILE...` 读取 Cursor 面板导出的用量 CSV。
- `--deepseek-export PATH...` 读取 DeepSeek 平台的 `usage_data_*.zip` 或解压
  文件夹，并按 `scripts/deepseek_platform.py` 的同一规则与本地 DeepSeek
  Harness 记录及 Claude Code 里的 DeepSeek 行合并。OpenCode 直连 DeepSeek 的调用
  按 Claude Code 的行同样处理，不会重复计数。

其他参数：

- `--out FILE`：输出路径（默认当前目录的 `token-galaxy.html`）。
- `--timezone ZONE`：IANA 时区（默认系统时区）。
- `--no-open`：只写文件，不打开浏览器。

终端会列出每个找到的来源及其日期范围和总量，也会说明哪些自动来源未找到并被
跳过。如果完全没有记录，命令以非 0 状态退出，列出搜索过的来源，不生成文件，
也不覆盖已有文件。如果存在压缩日志但没装 `zstd`，命令会说明跳过了几个压缩
文件、提示如何安装 `zstd`（例如 `brew install zstd`），其余记录照常生成；列出
的总量不包含被跳过的压缩文件。

HTML 以 `0600` 权限原子写入，写入失败时已有的旧页面保持完整。终端还会提示
英文提醒 `The file contains your real usage and costs. Check before sharing.`。
`scripts/` 里的采集脚本仍可用原有参数运行、输出不变，它们调用同一份
`token_galaxy` 代码。

## 隐私

- 只保留用量数字、模型名和时间。对话内容、提示词、回答、项目路径、会话编号和
  账号信息不会嵌入、写入或打印；内部用于去重的标识也不进入生成的页面。
- 命令不发起网络请求。HTML 带有包含 `default-src 'none'` 和
  `connect-src 'none'` 的 Content-Security-Policy，不含外部字体、脚本和图片。
- 嵌入的 JSON 会做 HTML 安全转义（`<`、`>`、`&` 和 Unicode 行分隔符写成 JSON
  转义），包含 `</script>` 或 HTML 的模型名只会显示为文字，不会执行。
- 独立页面没有 Import JSON 和清除数据按钮，数据只存在于这次页面查看的内存中；
  用真实记录生成时文件里仍有真实用量和费用，分享前请检查。
- 仓库不包含任何真实用量数据，测试使用临时 `HOME` 和合成记录。

## 已知限制

- 仅在 macOS 上测试过；Linux 和 Windows 尚未测试（not tested yet）。
- 只会自动扫描上面的默认本地位置和环境变量；其他工具需要先导出 JSON 或 CSV。
- Codex 的 `.jsonl.zst` 和 DeepSeek Harness 的 `.jsonl.zstd` 需要本机安装
  `zstd`；没有时这些压缩文件会被跳过并给出警告，也不计入总量。
- Cursor CSV 沿用现有脚本的转换规则，包括先用系统时区解释只有日期的字段，
  再转换到 `--timezone`。
- Insights 的可选区块取决于有哪些输入：作息需要本地活跃小时记录，Open-weight
  cost 需要 DeepSeek 平台导出，工具对比只覆盖本地调用汇总（不含 Cursor）。
- 独立页面不会在多次运行间保存数据；需要时重新运行命令。若要从共享的
  TypeScript 源码重新打包模板，需要 Node.js 和已锁定版本的开发依赖。

## Orca 插件

`orca-token-galaxy/` 是 Token Galaxy 的 Orca 侧栏插件，提供相同的 **Galaxy** 和
**Insights** 页面，可以读取运行 Orca 的电脑上 Claude Code、Codex 和 DeepSeek
Harness 默认目录里的每日 token 用量，也支持用户主动导入脱敏的用量 JSON。读取
由 trusted-worker 后台程序完成，只把每日总数保存在插件自己的存储里，不发起
网络请求。详见
[orca-token-galaxy/README.md](orca-token-galaxy/README.md)。

### 你批准的是什么

Token Galaxy 会运行一个后台程序，权限和你的用户账户相同，Orca 不会把它关在
沙箱里。从技术上说，有这种权限的程序可以读取和修改你的文件、使用已保存的
登录、联网、运行其他程序。Token Galaxy 的代码不做这些事，我们也有测试检查，
但 Orca 不会强制阻止。源代码是公开的。请在信任这个仓库时再安装。

**读什么：** 运行 Orca 的那台电脑上，Claude Code（`~/.claude/projects`、
`~/.config/claude/projects`）、Codex（`~/.codex/sessions`、
`~/.codex/archived_sessions`）和 DeepSeek Harness（`~/.dsh/sessions`）默认目录
里的会话记录文件。这些文件里也有你的对话。程序必须打开文件才能找到用量，保存
日期、模型名、token 数、调用次数，以及每天哪些小时有活动。在你打开面板或点击刷新时读取。放在自定义目录
里的记录不会被找到。
Cursor 的记录不会自动读取；Cursor 用量仍然通过把 CSV 导出转换成 JSON 后手动
导入。

**不读、不存什么：** 不打开凭据、设置和提示词历史文件。不保存对话、标题、文件
路径、项目名和会话号。

**存什么：** 每天每个工具、每个模型的 token 总数（输入、缓存、输出和合计）、调用
次数、每天哪些小时有活动、时区、上次更新时间，以及跳过的条数。这些计数也包括
找到的文件数、读过的文件数、用过缓存的文件数，以及重复记录数。模型名按记录原样
保存，所以私有部署的名称可能出现在面板和你导出的图片里。

**存在哪：** 那台电脑上 Orca 数据目录里本插件的存储
（`plugins-data/<插件标识>/storage.json`），没有加密。Orca 自己还会记录插件保存
数据的时间，不含保存的内容。

**联网：** Token Galaxy 不发起网络请求，不会把你的用量发送到任何地方。

**统计谁的用量：** 那台电脑上你的用户账户里能找到的全部记录，包括在 Orca 之外
的使用。它不是账单。

**更新：** 只有更新需要新权限时，Orca 才会再次询问。其他代码改动会沿用你已有的
批准。

**停用和删除：** 用 `orca plugin list` 查看插件标识。
`orca plugin disable <插件标识>` 停用插件，保留已存的总数。
`orca plugin uninstall <插件标识>` 删除插件和它保存的数据。**清除数据** 会删除
已存的总数，但再次打开面板会重新读取记录。以上操作都不会删除原始记录。

面板在两个页面顶部显示 **Local usage** 卡片。平时它是一行：绿点、上次更新时间
和小号 **Refresh** 按钮；点击这一行会展开来源、说明和合并规则。首次读取、没有
记录和部分来源失败时显示完整卡片。同一来源同一天同时有自动数据和手动导入时，
整天保留总数较大的那一份，绝不相加。Cursor 仍只支持手动导入，导出的图片不含
Local usage 卡片。

如果某次刷新因时间/数量上限中断了某个来源，已经读完的来源仍会保存并显示，没
读完的来源标为没读到，已读过的文件会留在 worker 的内存缓存里，下次点
**Refresh** 接着读，而不是从头开始。自动读取还会汇总输入、缓存、输出 token、
调用次数和活跃小时，因此只有自动数据时也能显示缓存占比、Weekly rhythm 和
How each tool works。费用仍只来自手动导入；自动与手动重叠的来源/日期不会重复
相加。

### 界面提示文案

首次打开时面板显示：

> Checking this computer for Claude Code, Codex and DeepSeek Harness usage records. Read only; checks only when the panel opens or you refresh.

清除数据确认：

> 删除 Token Galaxy 保存的总数（包括导入的数据）？原始记录不受影响。再次打开
> 面板会重新读取。原始记录已被清理的日期无法恢复。

### 安装面板

需要 Orca 1.4.325 或更高版本。插件只申请 `storage:own` 权限，以
`trusted-worker` 运行，并带一个后台 `main` 入口。正式使用时建议安装已核对的
固定标签，不要直接跟随默认分支。

```sh
git clone https://github.com/HumanMaxAI/token-galaxy
cd token-galaxy
git checkout v0.6.2
orca plugin install "$PWD/orca-token-galaxy"
```

Orca 会列出申请的权限，并给出带 `--approve` 的完整命令，照着再运行一次即可完成
安装。请安装 `orca-token-galaxy` 子目录，不要安装仓库根目录（根目录没有插件
清单）。

装好后在 Orca 右侧栏打开 **Token Galaxy**，点击 **Import JSON** 选择用量汇总
JSON 文件。打开面板时也会让 trusted-worker 读取默认本地记录目录；点击
**Refresh** 可以再次读取。可以在仓库根目录运行下面的命令生成 Claude Code 用量
文件：

```sh
python3 scripts/claude_usage.py --out claude_usage.json
```

然后在面板里导入 `claude_usage.json`。`scripts/` 里的其他采集脚本也能生成可
导入的 JSON：Codex 用 `python3 scripts/codex_usage.py --out codex_usage_export`
（导入 `codex_usage_export/codex_usage.json`），DeepSeek Harness 用 `python3
scripts/deepseek_usage.py --out deepseek_usage.json`（需要 `zstd`），OpenCode 用
`python3 scripts/opencode_usage.py --out opencode_usage.json`，Antigravity（`agy`）用 `python3 scripts/agy_usage.py --out agy_usage.json`，Gemini CLI 用
`python3 scripts/gemini_usage.py --out gemini_cli_usage.json`，Cursor 用
`python3 scripts/cursor_usage.py path/to/cursor-export.csv --out
cursor_usage.json`。运行这些脚本需要 Python 3.11 或更高版本。

更新：

```sh
cd token-galaxy
git pull
orca plugin install "$PWD/orca-token-galaxy"
```

如果 Orca 又给出带 `--approve` 的命令，再照着运行一次。

独立页面和插件共用 `orca-token-galaxy/src/` 里的 Galaxy、Insights 和渲染代码；
独立 HTML 模板是在开发时从这份源码打包出来的。

## 开发

在仓库根目录运行 Python 测试：

```sh
python3 -m unittest discover -s tests
```

运行插件检查：

```sh
cd orca-token-galaxy
orca plugin types .
tsc -p .
orca plugin test .
orca plugin check .
orca plugin validate .
```

开发工具（只用于开发）：

- 用 `npm ci && npm run build:standalone` 重新打包独立 HTML 模板（需要
  Node.js 和 `package-lock.json` 锁定版本的 esbuild；运行 `token-galaxy`
  本身不需要 Node.js）。
- 用 `python3 tools/make-screenshot.py` 从虚构的 12 个月演示数据重新生成
  `docs/screenshot.png` 和 `docs/insights.png`（需要无窗口的 Chrome/Chromium
  和 Python Pillow）。
- `scripts/` 里的采集脚本现在都是 `token_galaxy` 包的薄封装。

## 许可证

MIT 许可证，Copyright (c) 2026 HumanMaxAI。详见 [LICENSE](LICENSE)。

独立 HTML 只打包本仓库自己的 JavaScript 和 CSS，不包含任何第三方运行时
代码。`esbuild` 只是构建时的开发工具，不会进入 HTML 或 Python 包。
