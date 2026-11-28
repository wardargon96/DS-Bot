# 维护说明：跟上上游，只保留自己的补丁

这份文档写给「本地 checkout + fork 补丁分支」这种用法。目标是：

- **main 永远等于上游**（Fei-Craft/DS-Bot），不放任何自己的改动
- **自己的改动只存在于一个补丁分支**，每次上游发版就把它 rebase 到新版顶上

## 仓库结构

| 分支 | 作用 | 规矩 |
| --- | --- | --- |
| `main` | 上游镜像 | 只允许快进（`--ff-only`），禁止直接提交 |
| `feat/ds-bot-0.4.0-memory-switches` | 你的补丁（记忆开关 / 部件切换 / 配置弹窗） | 只有你的提交，rebase 到最新 main |
| `backup/*` | 自动回滚点 | `dsbot-sync` 每次同步前打 tag，保留最近 5 个 |

远端：

- `origin` = `git@github.com:Fei-Craft/DS-Bot.git`（上游，只读）
- `fork` = `git@github.com:wardargon96/DS-Bot.git`（你的仓库，可写）

## 日常升级：一条命令

```bash
dsbot-sync --push
systemctl --user restart dsh-web.service
```

`dsbot-sync`（在 `~/.local/bin/dsbot-sync`）依次做：

1. `git fetch origin --tags --prune`
2. 切 `main`，`git merge --ff-only origin/main`
3. 切补丁分支，先打 `backup/pre-sync-<时间>` tag，再 `git rebase origin/main`
4. `npm run build` + `LC_ALL=C npm test`（测试断言英文报错，中文 locale 会误报）
5. 构建产物 `client.js` 有变化就并回 HEAD
6. `--push` 时推 `main`（快进）和补丁分支（`--force-with-lease`）

不带 `--push` 只做本地，末尾会打印该执行的推送命令。

## 升级后验证

```bash
git -C ~/webdav/opencode/DS-Bot-latest log --oneline -2   # 顶上是你的补丁，下面是新上游
systemctl --user status dsh-web.service | head -3
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.3.133:3080/   # 401 表示服务在跑
```

浏览器里再刷新一次 dsh 页面。

## 冲突处理

只有「上游和你改了同一段」才会冲突，脚本会停下：

```bash
# 1. 打开冲突文件，两边都要的部分都留下
# 2. 标记已解决
git add <文件>
# 3. 继续
git rebase --continue
# 4. 重跑
dsbot-sync
```

放弃这次同步：`git rebase --abort`。

本次（v0.4.0 → v0.4.2）实际遇到的三处冲突，处理原则可参考：

- `bot-settings.js` 的 CSS：数值类（flex/尺寸）取上游新值，新增的选择器保留
- `parts.js` 的 `Object.assign(rt, …)`：两边新增的导出取并集（`switchPartNow` + `clearAutoSwitchChain`）
- `client.js`：构建产物，不要手工合并，取上游版本后重新 `npm run build`

## 回滚

从轻到重：

```bash
git tag -l 'backup/pre-sync-*'                       # 1. 回滚到同步前
git reset --hard backup/pre-sync-20261128-195401

git branch -a | grep backup                          # 2. 回到 rebase 前的原始分支
git reset --hard backup/ds-bot-memory-switches-20261128

# 3. 彻底回到官方 registry 版插件
cp ~/.dsh/backups/ds-bot-20261128-183512-0.4.2-registry/package.json ~/.dsh/profiles/web/
cp ~/.dsh/backups/ds-bot-20261128-183512-0.4.2-registry/pnpm-lock.yaml ~/.dsh/profiles/web/
cd ~/.dsh/profiles/web && pnpm install && systemctl --user restart dsh-web.service
```

## 三个坑

1. **不要用 `dsh plugin add ds-bot` 或界面里的重装**：那会把 profile 里的 `link:` 换回 registry 包，补丁立刻失效。升级只走 `dsbot-sync`。
2. **页面不会提示更新**：上游对 linked / 本地 checkout 故意不提供在线更新，所以不会误点。
3. **上游大版本可能要求新 dsh**：release notes 里出现 `verifiedDsh` / `minBot` 时，先升级 dsh 本体（`npm i -g @deepseek-ai/dsh@<版本>`）再同步。

## 加新功能

补丁分支上继续改，然后：

- 想保持「一个提交」：`git commit --amend`
- 想分开管理：另开分支（如 `feat/xxx`），各自 rebase，最后按需合并

只导出自己的改动（不含上游历史）：

```bash
git diff origin/main...HEAD > my-changes.patch
```

## 当前安装方式

`~/.dsh/profiles/web/package.json` 里：

```json
"ds-bot": "link:/home/wardargon/webdav/opencode/DS-Bot-latest/ds-bot"
```

即插件直接跑仓库代码；改完代码只需重启 `dsh-web.service`，不需要重新安装。
