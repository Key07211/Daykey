# Daykey

[English](README.en.md)

[![Release](https://img.shields.io/github/v/release/Key07211/Daykey?label=release)](https://github.com/Key07211/Daykey/releases/latest) [![Downloads](https://img.shields.io/github/downloads/Key07211/Daykey/total)](https://github.com/Key07211/Daykey/releases) [![Build](https://img.shields.io/github/actions/workflow/status/Key07211/Daykey/windows.yml?branch=main&label=build)](https://github.com/Key07211/Daykey/actions/workflows/windows.yml) ![Windows](https://img.shields.io/badge/Windows-x64-0078D4)

Daykey 是一个只在本机运行的 Windows 密码箱。Claude、Codex、Gemini 可以通过它**用**你的密码和 API 密钥，但**读不到**它们：密码由 Daykey 直接打进输入框，或者放进命令的环境变量，不会进入对话，也就不会被上传到模型服务商。

界面是一套毛玻璃外观：标题栏、侧栏和右侧面板是半透明的玻璃，列表和文字放在不透明的底上，保证看得清。浅色和深色跟随系统，也可以在设置里固定。

![主窗口，浅色和深色轮流显示](docs/media/looks.webp)

**Windows x64 · v0.4.0 · 中文 / English · 只存在本机**

## 下载

- **[安装版（Daykey-Setup.exe）](https://github.com/Key07211/Daykey/releases/latest/download/Daykey-Setup.exe)**
- **[便携版（Daykey-Portable.exe）](https://github.com/Key07211/Daykey/releases/latest/download/Daykey-Portable.exe)**：不用安装，直接运行

[Releases](https://github.com/Key07211/Daykey/releases/latest) 页面上还有带版本号的同名文件和 SHA-256 校验文件。程序还没有签名，Windows 第一次可能提示“Windows 已保护你的电脑”：点“更多信息”，再点“仍要运行”。第一次打开时设一个主密码，然后在「导入导出」里导入浏览器或其他密码管理器的导出文件，在「连接 agent」里一键连上 Claude、Codex、Gemini。

## Chrome 和 Edge 自动填充（0.4.0）

需要配套的 0.4.0 桌面端。开发分支的版本可能比上方的正式下载更新。无需复制密码或把光标放到输入框。

1. 打开并解锁 Daykey，在「设置 → 浏览器自动填充」点「设置扩展并生成配对码」。此操作把扩展复制到本机 Daykey 的 extension 目录，向当前 Windows 用户的 Chrome 和 Edge 注册本地消息主机。
2. 到 `chrome://extensions` 或 `edge://extensions` 打开开发者模式，点「加载已解压的扩展程序」，选择 Daykey 显示的目录。更新后重新执行设置并在浏览器中重新加载扩展。
3. 点击浏览器工具栏的 Daykey，把 8 位一次性配对码输入扩展。有效期 3 分钟。每个浏览器配置单独配对，最多 8 个。可在 Daykey 设置中取消所有配对。
4. 打开 HTTPS 登录页，点击扩展中的「填写账号和密码」。在 Daykey 面板核对完整网址来源，选择账号，点「仅填写并核对」。如需提交，可明确选择「核对后尝试提交」。

**Agent 使用**　在扩展中勾选「允许 Agent 请求填写本站」，按浏览器提示授予该网站权限。随后在该页面使用 `daykey_fill` 的 `field=browser`，例如 `daykey-bridge do codex fill ref=k_ab12cd34 field=browser`。条目权限和暂停设置继续生效，每次都要确认。只有显式传入 `submit=true` 时，面板才会提供提交选项。关闭网站授权可以停止 Agent 请求。

**验证范围**　复用 Dayjob 的表单识别逻辑。仅支持当前标签页顶层文档内、账号和密码同屏的单一登录表单。条目网址必须与当前 HTTPS 来源相同（含主机名及端口）。不跨子域、iframe 或浏览器猜测，不覆盖已有密码或不一致的用户名。注册、密码重设、多个可见密码框和无法确认的表单会停止。账号或密码含非 ASCII 字符时要求表单使用 UTF-8，避免提交时内容被改写。分步登录、验证码和通行密钥需要用户自行处理。不会自动改用键盘输入。

扩展在隔离脚本中触发输入事件，等待网页更新，复核原来的两个字段仍保留正确的值。`verified` 表示通过这次复核，`submitted` 表示触发了同源 POST 表单的提交事件。网站仍可能阻止提交、稍后更改字段或拒绝登录。请以网站的结果为准。目标网页能够读取填入的内容，请只在可信网站批准操作。密码不写入扩展存储、日志或 Agent 的填写回执。

## 它怎么保护密码

- **加密**：主密码经 Argon2id（64 MB 内存、3 轮）派生出密钥，用来解开一把随机的密码箱密钥；整个密码箱（条目和取用记录）用 AES-256-GCM 加密。在 Windows 上，整个文件外面再用 DPAPI 封一层，拷到别的电脑或别的 Windows 账户上，即使知道主密码也打不开。加密备份（.dkv）不带这一层，换电脑时用主密码导入。
- **上锁**：每次开机都要输入主密码。解锁后保持 12 小时（可改为 1、4、8、24 小时），按真实时间计算，电脑睡眠也算在内。需要解锁时，面板会从屏幕右边滑出来。
- **主密码只在你脑子里**：Daykey 不保存它，忘了就打不开，没有找回办法。请定期存加密备份。
- **不碰浏览器的密码库**：一键导入是打开浏览器并直接跳到它自己的密码设置页，由你点导出；选择导出的文件并核对摘要后确认导入。Daykey 保留原件，请妥善保管并手动清理明文 CSV。

## agent 怎么用密码

在「连接 agent」页点一下就连上。有两种连法：

- **按需（默认）**：Daykey 在 agent 的技能文件夹里放一个 `daykey` 技能。agent 平时只带着一句说明；要用密码时才运行一次 `daykey-bridge do …`，问完 Daykey 就退出。平时没有进程，没有连接，工具说明也不占对话。Claude Code、Codex、Gemini CLI 都支持。
- **常驻（MCP）**：把 Daykey 写成 MCP 服务器。agent 每开一个窗口就启动一个桥进程并一直留着，7 个工具的说明进每段对话；桥只有在调用时才去连 Daykey。Claude Desktop 不读技能文件夹，只能用这种。

连上一种会自动去掉另一种，随时可以在卡片上切换。

![「连接 agent」页：Claude Code、Claude Desktop、Codex、Gemini CLI 各一张卡片](docs/media/agents.webp)

| agent | 按需（技能） | 常驻（MCP） |
|---|---|---|
| Claude Code | `~/.claude/skills/daykey/SKILL.md` | `claude mcp add --scope user`（所有项目都能用） |
| Claude Desktop | 不支持 | `claude_desktop_config.json`（含 Microsoft Store 版的目录），重启生效 |
| Codex | `~/.codex/skills/daykey/SKILL.md`，命令行、IDE 插件和桌面版共用 | `~/.codex/config.toml` 的 `[mcp_servers.daykey]` |
| Gemini CLI | `~/.gemini/skills/daykey/SKILL.md`，第一次用时 Gemini 会先问你 | `~/.gemini/settings.json` 的 `mcpServers`，不设 `trust` |

按需时 agent 运行的命令和 MCP 工具一一对应，例如 `daykey-bridge do claude list query=github`、`daykey-bridge do claude fill ref=条目编号`、`daykey-bridge do codex run -e OPENAI_API_KEY -- python app.py`。

agent 能用的工具（按需时去掉 `daykey_` 前缀就是命令名）：

| 工具 | 做什么 | 密码会进对话吗 |
|---|---|---|
| `daykey_list` | 搜索条目，返回编号、名称、网站、账号 | 不会 |
| `daykey_fill` | `field=browser` 由扩展填写并核对两项。旧键盘模式把账号或密码打进当前有光标的输入框，默认马上按 Enter 提交（只填账号的一步除外）。打字前先检查光标：必须在该条目网站的网页输入框里，密码只打进密码框，否则不打字并说明光标在哪 | 不会 |
| `daykey_run` | 运行一条命令，把密钥放进环境变量；输出里的密钥（包括 base64、URL 编码等形式）会换成 `[daykey:名字]` | 不会 |
| `daykey_copy` | 复制到剪贴板，30 秒后清除，不进 Win+V 历史 | 不会 |
| `daykey_propose` | 请你存一个新条目，你在面板里输入密码，agent 只拿到编号 | 不会 |
| `daykey_read` | 读原文。只对你打开了「允许读明文」的条目有效，每次都问，读过的条目标为「已外露」 | **会** |
| `daykey_status` | 是否在运行、是否解锁 | 不会 |

两种连法都自带一段规则（MCP 的内置说明，或者技能文件），agent 一用 Daykey 就会读到：不许读、打印或复述密码，代填后不许回头读输入框或表单，直接提交。代填的返回结果里也会再提醒一次。这是 agent 会遵守的规则，不是技术上的锁：密码打进网页后，网页本身仍然拿着它。

![屏幕右边的面板：Claude Code 要填 GitHub 的密码、Codex 要带着 OpenAI 密钥运行命令（深色）、密码箱上锁时的解锁面板](docs/media/panels.webp)

每个请求都会在屏幕右边弹出确认面板。可以选「上锁前不再问」，只对这个 agent、这个条目、这个动作有效。每个条目可以单独设置哪些 agent 能用它。所有请求都记在「取用记录」里（加密保存，不含密码）。

![取用记录：哪个 agent、什么时候、对哪个条目做了什么](docs/media/log.webp)

### 用存好的 API 密钥启动命令行

```
daykey-bridge run -e ANTHROPIC_API_KEY -- claude
daykey-bridge run -e OPENAI_API_KEY -- codex
daykey-bridge run -e GEMINI_API_KEY -- gemini
```

`-e 变量名` 会用存在这个变量名下的 API 密钥，也可以写 `-e 变量名=条目编号`。密钥只放进这个进程的环境变量，输出同样会被遮住。「连接 agent」页里有带完整路径、可以直接复制的命令。

## 导入和合并

一键导入会直接打开各家的密码设置页：Google 密码管理器是网页；Chrome 和 Edge 的设置页（`chrome://password-manager/settings`、`edge://settings/autofill/passwords`）浏览器不接受从命令行打开，所以 Daykey 先打开一个本地小页面，等它出现在最前面后替你在地址栏输入这个地址。如果没跳过去，那个小页面上写着手动步骤。

从文件导入支持 Chrome、Edge、Google 密码管理器、Firefox、Safari、Bitwarden（CSV / JSON）、1Password、LastPass、KeePass（CSV）导出的文件，自己做的表格（列名中英文都行，认不出时让你指定每一列），`.env` 文件（变成 API 密钥），以及 Daykey 加密备份。

重复项的规则：

- 同一个网站（`accounts.google.com` 和 `mail.google.com` 都算 `google.com`）加同一个账号（不分大小写）算同一个条目。两边都没有账号时，密码也相同才算。API 密钥按服务商加名称匹配。
- 密码相同：合并备注和标签，补上缺的网址或账号。
- 密码不同：换成导入的新密码，旧密码放进历史（保留最近 5 个）。如果导入的文件带修改时间、而且比现有的旧，就只把它放进历史。
- 没有网址和名称、或者没有密码的行会跳过，并列出来。
- 上锁前可撤销最近一次导入或整理，后续改动过的条目或重复组会跳过。「整理重复项」用同样的规则整理已经存在的条目。

导出：加密备份（.dkv）；CSV（网站登录，Chrome 格式）和 .env（API 密钥）是明文，导出前要输主密码。

## 从源码构建

需要 Node.js 22.13 以上和 Go 1.22 以上。

```
npm ci
npm test                 # Node 测试，含真实 Go 桥的端到端测试
cd bridge && go test ./...
npm run package:win      # Windows 安装版和免安装版，输出到 release/
```

`--smoke-test <结果.json>` 会用一个临时目录启动真实程序：建密码箱、检查 DPAPI 封装、通过真实的桥做一次 MCP 会话，并把主窗口和面板的浅色、深色截图存到结果旁边。CI 每次都会在 Windows 上跑一遍。README 里的图也来自真实程序，条目都是编出来的示例。

图标的原图是 `desktop/assets/icon.svg`。界面用系统自带的字体。

扩展验收在 Windows 上运行 `npm run bridge:build`、`npx playwright install chromium --no-shell` 和 `npm run test:extension`。使用 Chrome for Testing、已安装的 Edge、临时配置和合成数据。脚本仅向测试配置预授予虚构站点权限，临时注册随机命名的消息主机，结束时移除。

## 还没做的

- KeePass `.kdbx`、Dayjob 密码库的直接导入
- 清理 Claude Code / Codex / Gemini 本地对话记录里出现过的密钥
- git 凭据助手，以及本机 API 网关（让程序不经环境变量也能用密钥）
- 自动更新和代码签名
