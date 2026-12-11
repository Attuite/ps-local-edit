# Photoshop 局部 AI 改图插件

Photoshop 内的简洁 UXP 面板，使用 PS 原生选区完成局部修改。本 Fork 由 Attuite 维护，保留 LK888 任务接口，并加入自定义 OpenAI 兼容图片编辑 API。

0.1.14 回填时按候选原图的像素宽高校验比例，避免 DPI 换算造成误报。回填失败时，面板会显示失败步骤和具体原因。

0.1.13 支持在 Windows 下载并打开独立 EXE 安装器。插件需要 Photoshop 26.0 或更新版本。

0.1.12 在「设置」中加入「更新」。插件读取 GitHub 上最新的正式 Release，下载并核对安装包后交给 Adobe 安装器。

0.1.11 清晰度改用直接点选的档位按钮，当前档位显示在「清晰度」后。点击候选图会按原选区位置直接回填为独立图层。

0.1.10 重排窄侧栏的选区、参考图、提示词和模型参数。尺寸默认显示当前值，按需展开。生成按钮下方显示提交、后台生成和失败状态。

0.1.8 修复输入输出比例与回填拉伸问题。「匹配选区比例」会选择接近选区的受支持输出比例，并显式提交 `aspect_ratio`；OpenAI 模式的自动尺寸也会转换为具体 `size`。上传副本仅增加白色补边以匹配输出画布，不裁切或拉伸原图；选区坐标计入补边和等比例压缩。补边位置、实际上传尺寸和输出参数保存在本机任务记录，历史恢复后仍按同一坐标回填；原始选区快照与蒙版不变。

Nano Banana 2/Pro 的补边采用[官方实际像素尺寸表](https://ai.google.dev/gemini-api/docs/image-generation)，例如标称 3:2 对应 1264×848、2528×1696 或 5056×3392。回填宽高使用同一缩放率，按原选区蒙版隐藏补边。比例差异超过目标画布 1 像素时停止回填，可保存原图手动处理。

0.1.9 新增 Nano Banana 3，可选模型默认、1K、2K、4K 和 8K，并按 [Google 的像素尺寸表](https://aistudio.google.com/docs/image-generation#aspect-ratios-and-image-size)计算上传补边。例如 8K 的 1:1 为 8192×8192，16:9 为 10880×6120。LK888 的模型及档位开放情况以实际服务为准。

点击候选图回填时，插件会对照本机保存的输入图和模型返回图。多处对应结构能共同确认缩放或位移时，先校正智能对象，再加蒙版。校正后若边缘只剩窄条未被返回图覆盖，边缘会渐变到下方原图。结构匹配不足时，面板会提示已按任务坐标放置，可在 Photoshop 内微调。这个步骤也适用于保存了原始输入的历史结果。

0.1.7 增加上传前自动压缩。按每张图片 Base64 解码后的文件大小检查，超过 10,000,000 字节才处理，目标控制在 9.5MB 内；先保持像素尺寸进行 PNG 无损重编码，再尝试 JPEG 质量压缩，仍超限才等比例缩小上传副本。选区图、参考图、拖入及粘贴入口均覆盖；一次生成多张时共用压缩结果。模型提示词中的选区坐标随上传副本缩放，回填继续使用原选区尺寸和蒙版。本机原始选区快照和磁盘原文件不改动，超大参考图在加入面板时保存压缩后的副本。JPEG 副本将透明背景合成为白色；缩小可能减少细节。单张导入参考图上限为 60MB。压缩失败或超时在提交前报错，不自动重试生图。

0.1.6 将历史选择器改为 WebView 中的标准 HTML 下拉框，按记录 ID 统一恢复标题、提示词、输入图片、生成参数及结果，避开原生 UXP 下拉框选中状态不同步的问题。切换前仍保存当前编辑；后台更新不会重建选项，切换进行中暂时禁用选择器。

0.1.5 曾改为按 UXP 下拉框的 `selectedIndex` 切换，实际使用仍有标题和内容不更新的反馈，由 0.1.6 替代。

0.1.4 将顶部多行标签改为收起的「历史记录」下拉选择，保留全部旧记录及新建改图功能。切换记录前保存当前输入，后台状态更新不会重建已展开的菜单。

0.1.3 为整个面板增加纵向滚动条，长设置页及改图页均可向下滚动；面板高度随 Photoshop 面板大小调整。

## 耗时诊断（Attuite 0.1.2）

正常使用时自动记录提交与每次状态查询的时间；「设置 → 导出耗时记录」可保存 JSON。「检查已有任务状态」只对最近一笔 LK888 历史任务发送一次 GET 查询，不提交生图，不覆盖历史图片或任务状态。没有 LK888 历史任务时不会发请求。

记录包括本机密钥读取完成、请求发出、响应头到达、响应体读取完成、超时回调触发、查到终态、实际轮询间隔和因查询尚未返回而跳过的轮询次数。响应头仅记录 Date、Age、Cache-Control、X-Cache、CF-Cache-Status、Via，用于辅助判断缓存；不读取或导出 Authorization。每个任务保留最近 200 次查询及累计次数，记录仅保存本机，不包含 API Key、提示词、输入/结果图片或结果 URL。

此版本保持原来的 4 秒轮询、60 秒状态请求超时及生成参数，不通过改超时掩盖原因。若单次请求到响应头接近 60 秒且记录了超时，可定位到请求链路等待；若实际 timerGapMs 接近一分钟而 HTTP 很快，则指向宿主定时器调度延后；若请求很快却持续返回旧状态，需要结合响应缓存头和平台实际完成时间判断。HTTPS 代理是否经过某节点需结合代理连接日志，不能仅靠 Via 头确定。旧任务的已结束请求无法补录。

## 自定义 API（Attuite 0.1.1）

1. 打开「设置」，接口类型选择「OpenAI 兼容 · 图片编辑」。
2. 填写服务的 Base URL（通常是 `https://你的服务/v1`）与自己的 API Key，点击「保存连接设置」。只填写域名会自动补 `/v1`；带自定义路径的地址按原样使用。
3. 在「模型管理」输入服务支持的图像编辑模型 ID，点击「添加 / 更新」。也可从 API 刷新模型列表。
4. 返回改图，选择该模型、清晰度与尺寸后生成。检查连接仅请求 `/models`，不提交生成任务。

此模式使用 `POST <Base URL>/images/edits`，以 multipart 上传原始图片，支持同步返回的 `data[].b64_json` 或 HTTPS `data[].url`。单图字段是 `image`，多图字段是 `image[]`；服务需要支持相应格式。参考 [OpenAI 官方接口说明](https://developers.openai.com/api/reference/resources/images/methods/edit)。聊天、Responses、Gemini 原生和其他异步任务协议暂不支持；LK888 可继续选择原有模式。

每张结果单独请求一次，最多 4 张。同步生成在后台进行，最长等待 5 分钟；网络中断或 PS 退出后不能查询该同步请求，须先到服务平台核对，避免重复计费。已返回的图片保留在历史记录。API 地址和模型列表保存本机，密钥按接口类型和地址分别存入 UXP secureStorage；历史任务保留提交时的地址，切换服务不会把旧任务或旧密钥发送给新地址。远程地址要求 HTTPS，本机 localhost 可用 HTTP。

OpenAI 模式的尺寸是模型输出尺寸，输入副本补边至对应比例，回填保持等比例并使用原蒙版。更换接口后，应重新选择适用的清晰度与尺寸。默认模型只是示例，是否可用以你配置的服务为准。

## 功能

- 框选或套索读取选区，紧贴选区捕获参考画面并保留原选区蒙版。
- 添加、拖入或粘贴截图作为编号参考图。
- 输入修改要求，选择模型、清晰度、尺寸及 1–4 张结果。
- 多处改图可后台生成；通过顶部「历史记录」下拉框切换，恢复对应输入及结果。
- 点击候选图按原图结构对齐并使用原选区蒙版回填，可重复添加。
- 点击「保存原图」或使用候选图的右键菜单保存原始文件。
- 设置页保存 API Key。自定义服务可以刷新模型列表或手动管理模型 ID。
- 语音按钮提示使用 Windows 的 Win+H 听写。

## 安装

需要 Photoshop 26.0（Photoshop 2025）或更新版本。输入区、历史和候选结果使用本地 WebView，该功能需要 UXP 8.0。 [Adobe UXP 版本说明](https://medium.com/adobetech/updates-for-creative-cloud-desktop-extensibility-0dd5c663563e)

1. 从 [GitHub Releases](https://github.com/Attuite/ps-local-edit/releases) 下载对应平台的安装包。Windows 双击 `ps-local-edit-setup.exe`，无需 Creative Cloud。macOS 双击 `ps-local-edit.ccx`，由 Creative Cloud 安装。
2. 若本地 CCX 无法安装，通过 Adobe UXP Developer Tool 添加 `plugin/manifest.json`，点击 Load。
   若已安装 Adobe 官方 UXP CLI，也可运行 `./scripts/load-local.ps1`，或使用 `-UxpCommand` 指定 CLI 路径；Photoshop 必须启用开发模式并返回主界面。
3. 在 PS 增效工具中打开面板，进入设置选择接口，填写并保存自己的 API 地址和 Key。
4. 在 RGB 文档选择区域，点击更新选区，输入要求后生成。
5. 生成完成后点击候选图，将它回填到原选区。

更新后还需在 Photoshop「帮助 → 系统信息」确认实际加载的版本；安装器显示 Enabled 不代表当前会话已切换。若同一插件残留多个版本登记，先备份本机 `UXP/PluginsStorage/PHSP/<主版本>/External/com.local.lk888.psedit`，再清理旧登记并恢复数据、安装最新版。Adobe 卸载可能移除该 ID 的共享设置与历史，不能直接卸载后丢弃备份。

密钥保存在本机 UXP secureStorage。默认 LK888 连接的下拉菜单固定显示 GPT Image 2.5、Nano Banana 3、Nano Banana 2.1 和 Nano Banana Pro。自定义服务请选用该服务支持的图像编辑模型。模型可用性、速度及费用以平台账号为准。一次生成多张会提交多个任务。

## 更新与发布

Windows 上从 0.1.12 切换到 EXE 更新流程，需要先运行一次 0.1.13 或更新版本的 Windows 安装包。之后在「设置 → 更新」下载并校验新版 EXE，确认 Photoshop 的启动提示即可打开安装程序。安装完成后保存文档并重启 Photoshop。macOS 使用同版本的 CCX 安装包。

Windows 安装器仅更新当前用户的插件程序和登记记录。同一 Windows 用户和 Photoshop 主版本内的 API Key、设置及改图历史沿用原存储。首次使用的同事在插件设置里填写自己的 Key。

维护者先递增 `plugin/manifest.json` 的版本并提交源码，再用 Adobe UXP Developer Tool 生成 CCX。运行 `./scripts/windows-installer/Build.ps1 -Package <CCX路径>` 生成 `.tools/releases/<版本>/ps-local-edit-setup.exe`。将 EXE 和命名为 `ps-local-edit.ccx` 的 CCX 一同上传到版本对应的 GitHub Release。确认附件已上传后，将该 Release 正式发布为最新版本。插件按平台选择附件，并核对 GitHub 提供的下载大小与 SHA-256。

## 开发

核心测试无需额外依赖，使用 Node.js 执行：

```sh
node --test tests/*.test.cjs
```

浏览器集成检查（需要可用的 Playwright 和 Chrome；可用 `NODE_PATH` 指向已有 Playwright 包目录）：

```sh
node scripts/check-history.cjs
node scripts/check-upload.cjs
```

使用合成的 35、34、33 三条记录运行实际 `main.js`、历史选择页、输入页和结果页，验证往返切换、编辑保留及后台更新不重建菜单。UXP 消息桥与本机存储在浏览器中模拟；此检查不代表 Photoshop 内鼠标操作验收，不读取真实密钥或提交生成。

`check-upload.cjs` 使用合成大图检查真实浏览器 PNG 无损重编码、JPEG 质量压缩、压缩消息桥及超大参考图拖入/粘贴，不读取用户图片或调用生图接口。

Windows 打包：

```powershell
./scripts/package.ps1
```

浏览器检查脚本使用 Playwright；本机版本引用了本地运行时路径，其他环境需调整引用。

## 边界

生成与添加图层分开。历史保存输入和结果，但导入时必须回到原文档，画布尺寸变化会阻止自动导入。输入图片和提示词发送到设置中保存的 API 服务；图片下载不附带 API Key。原选区蒙版限制显示区域，模型可能改变区域内构图。原始选区快照使用无损 PNG，超大上传副本按上面的规则压缩；结果保存模型原始文件。上传压缩、回填缩放和模型输出分辨率会影响显示细节。

## 来源与许可

选区捕获、坐标变换、智能对象和蒙版模块复用 [FromPS / ToPS](https://github.com/dgl-10/PhotoshopPlugin)，版本 `2fc17b33f1406e39b73cb09d2042fb6acb248a68`。项目保留其 CC BY-NC-SA 4.0 许可及商业使用说明，见 [LICENSE](LICENSE) 与 [来源说明](plugin/NOTICE.md)。本适配版供个人非商业使用。
