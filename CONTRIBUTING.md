# 参与 RealVoice 开发

日常改动走 **短期分支 → `develop` → `main`**。`develop` 用来集成和验证，`main` 是默认分支，保留稳定版本。`gh-pages` 单独部署演示站，不参与插件合并。

## 提交一项改动

从最新的 `develop` 开始，每个分支只处理一个主题。以下示例修复音频定位问题。

```sh
git fetch origin
git switch --no-track -c fix/audio-seek origin/develop
# 修改文件，完成验证，再按文件暂存并提交
git push -u origin fix/audio-seek
```

分支名用 `<类型>/<主题>`，例如 `feature/export-srt`。Codex 使用 `codex/<类型>-<主题>`，例如 `codex/feature-export-srt`。主题用小写英文字母和数字，单词之间用连字符。

| 用途 | 分支类型 | 从哪里创建 | PR 目标 | 合并方式 |
| --- | --- | --- | --- | --- |
| 日常改动 | `feature`、`fix`、`refactor`、`docs`、`test`、`ci`、`chore` | `develop` | `develop` | Squash and merge |
| 发布 | 直接使用本仓库的 `develop` | — | `main` | Create a merge commit |
| 线上紧急修复 | `hotfix` | `main` | `main` | Squash and merge |
| 同步紧急修复 | 直接使用本仓库的 `main` | — | `develop` | Create a merge commit |

创建 PR 时检查 **base**，日常改动要从默认的 `main` 改为 `develop`。标题概括改动，正文说明影响、验证结果和未验证项。可以先开草稿，检查通过并完成审阅后合并。合并后删除短期分支，保留所有长期分支，不强推。

## 验证

向 `develop` 或 `main` 提交 PR 时，GitHub Actions 会检查分支名和合并方向，运行测试及打包预检。推送到这两个分支时会再次运行测试及打包预检。

本地使用 Node.js 22，在项目根目录执行以下命令。安装 FFmpeg 和 ffprobe 可覆盖音视频用例。

```sh
cd plugin
node --test --test-concurrency=1 test/*.test.mjs
npm pack --dry-run
```

模拟引擎也会检查可用内存。若测试因内存预留失败，可像 CI 一样仅为测试进程设置 `REALVOICE_MEMORY_RESERVE_MIB=512`。无需更改本机模型配置。

入口或打包范围变更还需在独立 DSH profile 中验证安装、侧栏和停用，记录 `dsh --version`。纯文档改动在本地核对内容和相对链接即可。提交前检查差异，不包含用户音频、转写内容、模型、缓存或凭证。

## DSH 宿主兼容性复测

在 Windows 上，用一个全新的 `DSH_HOME` 和独立 Web profile（不要使用日常配置）启动目标 DSH 版本。安装待测 tgz，启用与宿主版本一致的官方语音输入和朗读 bundle。用 `--no-open --host 127.0.0.1 --port 0` 启动 Web，取终端打印的本机登录链接；不要把链接或令牌提交到仓库。

在另一个终端中设置 `REALVOICE_TEST_URL` 为该本机链接，`REALVOICE_TEST_ROOT` 为这个独立 DSH_HOME 下实际的 `audio-workbench` 绝对目录，然后运行：

```sh
cd plugin
node test/dsh-compat-smoke.mjs
```

脚本要求空白录音库、默认原生语音选择与未配置的本机 ASR；只使用合成样例和回环模拟 ASR。在 Windows 另验证系统 TTS。完成后还原测试设置、删除本次录音及合成样例。它不等同于完整模型准确度或浏览器界面测试；还需从全局入口与会话右栏打开工作台，并在卸载后检查健康路由不再响应。

## 发布与紧急修复

1. 在 `develop` 核对待发布的改动、[插件版本](./plugin/package.json)和验证结果，提交 `develop → main` 的发布 PR。长期分支之间选择 **Create a merge commit**，保留共同历史。
2. 正式发布时，在 `main` 的发布合并提交上创建与插件版本一致的注释标签 `vX.Y.Z`，只推送这个标签。合并 PR 不会自动发布 npm 包。
3. 紧急修复从最新的 `main` 创建，例如 `hotfix/startup-crash`。合入 `main` 后立即提 `main → develop` 的同步 PR，确保下次发布包含修复。
