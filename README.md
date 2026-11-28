# dsh-gemini-custom

DeepSeek Harness（DSH）的独立自定义 Gemini 原生协议插件，直接向 `ctx.llm` 注册专属 `LlmAdapter`，与官方「模型」页（`llm-pi-ai`）完全解耦。

## 核心能力

- **独立提供商管理**：通过设置页独立的「Gemini」面板管理自定义 Gemini 端点、代理地址、API 密钥、模型目录与重试策略，实时热注册到应用模型选择器，不修改「模型」页配置。
- **独立代理路由**：支持为单个提供商或整个插件配置 `http://`、`https://` 或 `socks5://` 代理（含模型拉取、流式对话、原生生图与 `gemini_audio` 全链路），不影响宿主中其他模型路由的代理策略。
- **Gemini 原生生图**：对白名单内模型启用 `@google/genai` 原生 `generateContent`（`responseModalities: ['TEXT', 'IMAGE']`），保留完整上下文并支持多轮改图，生成图片自动以附件形式返回会话。
- **本地音频直连工具（`gemini_audio`）**：支持 `wav / mp3 / m4a / aiff / aac / ogg / flac / amr` 本地音频文件直传 Gemini 进行转写与理解，返回正文及 `AUDIO` / `total` token 统计。
- **双语界面支持**：前端设置面板与插件元数据均提供中英文（`zh` / `en`）文案，跟随 DSH 语言切换自动更新。

## 挂载方式

本插件提供默认的 Cordis 挂载补丁 [cordis.patch.yml](cordis.patch.yml)，将其加入 DSH 的插件加载配置即可生效：

```yaml
- insert:
    - id: gemini-custom
      name: 'dsh-gemini-custom'
      config:
        proxyURL: ''
        providers: {}
        audioTool:
          enabled: true
          model: gemini-2.5-flash
          prompt: "请转写这段音频并简要总结其内容。"
          maxBytes: 20971520
          allowedRoots: []
          timeoutMs: 120000
        imageGeneration:
          models: []
          responseModalities:
            - TEXT
            - IMAGE
          maxImageBytes: 20971520
```

## 配置说明

### 1. 全局代理与 `providers`（静态提供商配置，可选）

插件顶层支持配置 `proxyURL`（支持 `http://`、`https://`、`socks5://`），作为所有未单独指定代理的提供商及工具的默认代理；留空时沿用宿主环境代理（`HTTP_PROXY` / `HTTPS_PROXY`）或直连。

除在 Web 界面的「设置 → Gemini」中添加提供商外，也可在 `cordis.patch.yml` 中静态声明：

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `displayName` | 提供商显示名称 | 提供商 ID |
| `baseURL` | 自定义 Gemini 接口地址（是否携带 `/v1beta` 或 `/v1` 均可自动规范化） | — |
| `proxyURL` | 该提供商专用的代理地址（支持 `http://`、`https://`、`socks5://`，覆盖插件默认代理） | 插件默认 `proxyURL` |
| `apiKey` | Gemini API 密钥 | — |
| `models` | 模型列表（含 `id`、`name`、`contextWindow`、`maxTokens`、`input`）；留空时启动自动发现 | 自动发现或内置默认 |

### 2. `audioTool`（`gemini_audio` 工具配置）

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `enabled` | 是否注册 `gemini_audio` 工具 | `true` |
| `provider` | 复用指定提供商 ID 的地址、代理与密钥；留空时自动取首个已配置密钥的提供商 | — |
| `baseURL` / `proxyURL` / `apiKey` | 工具专用覆盖端点、代理与密钥（优先级高于 `provider`） | — |
| `model` | 默认使用的 Gemini 模型 ID | `gemini-2.5-flash` |
| `prompt` | 未指定问题时的默认提示词 | `请转写这段音频并简要总结其内容。` |
| `maxBytes` | `inlineData` 允许的最大音频字节数 | `20971520`（20 MiB） |
| `allowedRoots` | 允许读取的本地目录白名单；为空表示不限制路径 | `[]` |
| `timeoutMs` | 单次请求超时时间（毫秒） | `120000` |

### 3. `imageGeneration`（原生生图配置）

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `models` | 静态启用的生图模型 ID 扁平列表（与面板勾选的 `image-models.json` 取并集） | `[]` |
| `responseModalities` | 发送给 Gemini 的 `responseModalities` | `['TEXT', 'IMAGE']` |
| `maxImageBytes` | 单张生成图片允许的最大字节数 | `20971520`（20 MiB） |

## 运行时数据与接口

### 本地持久化文件

以下文件由插件运行时自动读写，已在 `.gitignore` 中忽略，请勿提交到版本库：

- `gemini-providers.json`：面板维护的自定义 Gemini 提供商配置（含 API 密钥）。
- `image-models.json`：面板勾选的原生生图模型 ID 白名单。

### 内部 HTTP 通道

| 路径 | 方法 | 用途 |
| --- | --- | --- |
| `/api/dsh-gemini-custom/providers` | `GET` / `POST` | 查询、保存或删除提供商，并原子热更新 `ctx.llm` 路由 |
| `/api/dsh-gemini-custom/discover` | `POST` | 向指定 Gemini 端点拉取支持 `generateContent` 的模型列表 |
| `/api/dsh-gemini-custom/image-models` | `GET` / `POST` | 读写原生生图模型白名单 |
| `/api/dsh-gemini-custom/schema` | `GET` | 导出插件配置 Schema JSON |

## 路由冲突说明

每个提供商在 DSH 的 `ctx.llm` 中拥有唯一的 `Provider ID`。若某个 ID 已被其他插件（例如官方「模型」页的旧配置）占用，本插件在启动时会自动跳过该冲突路由并在面板标记「路由冲突」，保存时返回 `409` 提示；删除冲突来源或更换 `Provider ID` 即可接管。
