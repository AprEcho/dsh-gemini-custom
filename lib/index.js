/**
 * Standalone custom Gemini endpoint and protocol plugin for DeepSeek Harness.
 *
 * Registers its own `LlmAdapter` directly on `ctx.llm` (isolated from `llm-pi-ai`),
 * supports Gemini native image generation (`generateContent` with `responseModalities`),
 * exposes the `gemini_audio` tool for local audio analysis, and serves a dedicated
 * HTTP bridge for the web Settings -> Gemini panel.
 *
 * @module dsh-gemini-custom
 */
import Schema from '@deepseek-ai/schemastery';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, extname, resolve, sep, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const IMAGE_MODELS_FILE = join(PLUGIN_DIR, 'image-models.json');
const PROVIDERS_FILE = join(PLUGIN_DIR, 'gemini-providers.json');

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_AUDIO_MODEL = 'gemini-2.5-flash';
const DEFAULT_AUDIO_PROMPT = '请转写这段音频并简要总结其内容。';
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_AUDIO_TIMEOUT_MS = 120_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 180_000;
const DEFAULT_CONTEXT_WINDOW = 1_048_576;
const DEFAULT_MAX_TOKENS = 8_192;
const DEFAULT_MAX_INLINE_AUDIO_TOTAL_BYTES = 25 * 1024 * 1024;
const DEFAULT_TRANSCODE_THRESHOLD_BYTES = 8 * 1024 * 1024;
const DEFAULT_TRANSCODE_TARGET_BYTES = 10 * 1024 * 1024;
const MAX_RAW_AUDIO_BYTES = 512 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 30_000;
const AUDIO_CACHE_MAX_ENTRIES = 8;
const AUDIO_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const AUDIO_MOUNT_TAG = 'dsh-gemini-audio-mount';

const PROVIDER_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks5:', 'socks5h:']);
const FETCH_STATE_SYM = Symbol.for('dsh-gemini-custom.proxy-fetch.v2');
const FETCH_WRAPPED_SYM = Symbol.for('dsh-gemini-custom.proxy-fetch-wrapped.v2');
const SCOPED_DISPATCHER_SYM = Symbol.for('dsh-gemini-custom.scoped-dispatcher.v1');

/** Persisted flat allowlist of model IDs enabled for native image generation. */
let imageModelsCache = null;

/** Persisted provider map managed by this plugin: id -> { displayName, baseURL, proxyURL, apiKey, models, retryPolicy }. */
let providersCache = null;

/** Cached undici module and proxy dispatchers keyed by normalized proxy URL. */
let undiciModPromise = null;
let undiciModSync = null;
const proxyDispatchers = new Map();

function getProxyFetchState() {
  if (!globalThis[FETCH_STATE_SYM]) {
    globalThis[FETCH_STATE_SYM] = {
      als: new AsyncLocalStorage(),
      installed: false,
      baseDispatcher: null,
      wrapper: null
    };
  }
  return globalThis[FETCH_STATE_SYM];
}

function originOfUrl(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    return new URL(value).origin;
  } catch (e) {
    return '';
  }
}

function isLoopbackOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const h = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h.startsWith('127.');
  } catch (e) {
    return false;
  }
}

function resolveScopedDispatcher(store, baseDispatcher, reqOrigin) {
  const dispatcher = store && typeof store === 'object' && 'dispatcher' in store ? store.dispatcher : store;
  if (!dispatcher) return baseDispatcher;
  const targetOrigin = store && typeof store === 'object' ? (store.targetOrigin || '') : '';
  if (isLoopbackOrigin(reqOrigin) && (!targetOrigin || reqOrigin !== targetOrigin)) {
    return baseDispatcher;
  }
  return dispatcher;
}

/**
 * Install an AsyncLocalStorage-backed global undici dispatcher wrapper so proxy
 * routing survives outer `globalThis.fetch` wrappers (such as `dsh-experimental-inspector`,
 * which constructs `new Request(input, init)` and drops custom `init.dispatcher`).
 * Loopback origins (e.g. local proxy/context sidecars) bypass the scoped proxy unless
 * they match the call's explicit `targetOrigin`.
 */
function ensureProxyDispatcherHook(undici) {
  if (!undici || typeof undici.Dispatcher !== 'function'
    || typeof undici.getGlobalDispatcher !== 'function'
    || typeof undici.setGlobalDispatcher !== 'function') {
    return;
  }
  const state = getProxyFetchState();
  const current = undici.getGlobalDispatcher();
  if (state.installed && current && current[SCOPED_DISPATCHER_SYM]) return;
  if (current && current[SCOPED_DISPATCHER_SYM]) {
    state.installed = true;
    state.wrapper = current;
    return;
  }
  state.baseDispatcher = current;
  class ScopedProxyDispatcher extends undici.Dispatcher {
    dispatch(options, handler) {
      const reqOrigin = options && options.origin ? String(options.origin) : '';
      const target = resolveScopedDispatcher(state.als.getStore(), state.baseDispatcher, reqOrigin);
      return target.dispatch(options, handler);
    }
    close() {
      return state.baseDispatcher && typeof state.baseDispatcher.close === 'function'
        ? state.baseDispatcher.close()
        : Promise.resolve();
    }
    destroy(err) {
      return state.baseDispatcher && typeof state.baseDispatcher.destroy === 'function'
        ? state.baseDispatcher.destroy(err)
        : Promise.resolve();
    }
  }
  const wrapper = new ScopedProxyDispatcher();
  wrapper[SCOPED_DISPATCHER_SYM] = true;
  undici.setGlobalDispatcher(wrapper);
  state.wrapper = wrapper;
  state.installed = true;
}

/**
 * Fallback `globalThis.fetch` wrapper when `undici.setGlobalDispatcher` is unavailable.
 */
function ensureProxyFetchHook() {
  const state = getProxyFetchState();
  if (state.installed) return;
  const currentFetch = globalThis.fetch;
  if (typeof currentFetch !== 'function' || currentFetch[FETCH_WRAPPED_SYM]) return;
  const wrapped = function dshGeminiProxyFetch(input, init) {
    const reqUrl = typeof input === 'string' ? input : (input instanceof URL ? input.href : input?.url);
    const dispatcher = resolveScopedDispatcher(state.als.getStore(), undefined, originOfUrl(reqUrl));
    if (!dispatcher) return currentFetch.call(this, input, init);
    if (init && typeof init === 'object' && 'dispatcher' in init && init.dispatcher !== undefined) {
      return currentFetch.call(this, input, init);
    }
    const nextInit = init ? { ...init, dispatcher } : { dispatcher };
    return currentFetch.call(this, input, nextInit);
  };
  wrapped[FETCH_WRAPPED_SYM] = true;
  globalThis.fetch = wrapped;
}

/** Resolve `undici` from direct deps, `@deepseek-ai/dsh-http-proxy`, or the host entrypoint. */
async function loadUndici() {
  if (undiciModSync) {
    ensureProxyDispatcherHook(undiciModSync);
    return undiciModSync;
  }
  if (!undiciModPromise) {
    undiciModPromise = (async () => {
      const accept = (mod) => {
        if (!mod || !mod.ProxyAgent) return null;
        undiciModSync = mod;
        ensureProxyDispatcherHook(mod);
        return mod;
      };
      try {
        const hit = accept(await import('undici'));
        if (hit) return hit;
      } catch (e) { /* try fallbacks */ }
      for (const anchor of ['@deepseek-ai/dsh-http-proxy', '@deepseek-ai/dsh-llm']) {
        try {
          const resolved = import.meta.resolve(anchor);
          const req = createRequire(fileURLToPath(resolved));
          const hit = accept(req('undici'));
          if (hit) return hit;
        } catch (e) { /* next */ }
      }
      if (process.argv[1]) {
        try {
          const req = createRequire(resolve(process.argv[1]));
          const hit = accept(req('undici'));
          if (hit) return hit;
        } catch (e) { /* ignore */ }
      }
      return null;
    })();
  }
  return undiciModPromise;
}

function normalizeProxyUrl(url) {
  if (typeof url !== 'string') return '';
  return url.trim();
}

function isValidProxyUrl(value) {
  const clean = normalizeProxyUrl(value);
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return PROXY_PROTOCOLS.has(parsed.protocol) && Boolean(parsed.hostname);
  } catch (e) {
    return false;
  }
}

function createDispatcherFromUndici(undici, proxyUrl) {
  const parsed = new URL(proxyUrl);
  if (parsed.protocol === 'socks:' || parsed.protocol === 'socks5:' || parsed.protocol === 'socks5h:') {
    if (typeof undici.Socks5ProxyAgent !== 'function') {
      throw new Error('dsh-gemini-custom: installed undici does not support SOCKS5 proxies');
    }
    const socksUrl = parsed.protocol === 'socks5h:'
      ? proxyUrl.replace(/^socks5h:/i, 'socks5:')
      : proxyUrl;
    return new undici.Socks5ProxyAgent(socksUrl);
  }
  return new undici.ProxyAgent(proxyUrl);
}

function getProxyDispatcherSync(proxyUrl) {
  const clean = normalizeProxyUrl(proxyUrl);
  if (!clean) return undefined;
  if (proxyDispatchers.has(clean)) return proxyDispatchers.get(clean);
  if (!undiciModSync) return undefined;
  const dispatcher = createDispatcherFromUndici(undiciModSync, clean);
  proxyDispatchers.set(clean, dispatcher);
  return dispatcher;
}

async function getProxyDispatcher(proxyUrl) {
  const clean = normalizeProxyUrl(proxyUrl);
  if (!clean) return undefined;
  if (!isValidProxyUrl(clean)) {
    throw new Error(`dsh-gemini-custom: invalid proxy URL "${clean}" (supported: http, https, socks5)`);
  }
  if (proxyDispatchers.has(clean)) return proxyDispatchers.get(clean);
  const undici = await loadUndici();
  if (!undici) {
    throw new Error('dsh-gemini-custom: proxy configured but undici module could not be resolved');
  }
  const dispatcher = createDispatcherFromUndici(undici, clean);
  proxyDispatchers.set(clean, dispatcher);
  return dispatcher;
}

function runWithProxySync(proxyUrl, fn, targetUrl) {
  const dispatcher = getProxyDispatcherSync(proxyUrl);
  if (!dispatcher) return fn();
  ensureProxyFetchHook();
  return getProxyFetchState().als.run({ dispatcher, targetOrigin: originOfUrl(targetUrl) }, fn);
}

async function runWithProxy(proxyUrl, fn, targetUrl) {
  const dispatcher = await getProxyDispatcher(proxyUrl);
  if (!dispatcher) return fn();
  ensureProxyFetchHook();
  return getProxyFetchState().als.run({ dispatcher, targetOrigin: originOfUrl(targetUrl) }, fn);
}

function closeAllProxyDispatchers() {
  const state = getProxyFetchState();
  if (state.installed && undiciModSync && typeof undiciModSync.getGlobalDispatcher === 'function'
    && typeof undiciModSync.setGlobalDispatcher === 'function') {
    try {
      if (undiciModSync.getGlobalDispatcher() === state.wrapper && state.baseDispatcher) {
        undiciModSync.setGlobalDispatcher(state.baseDispatcher);
        state.installed = false;
      }
    } catch (e) { /* ignore */ }
  }
  for (const dispatcher of proxyDispatchers.values()) {
    try {
      if (dispatcher && typeof dispatcher.close === 'function') {
        void Promise.resolve(dispatcher.close()).catch(() => {});
      }
    } catch (e) { /* ignore */ }
  }
  proxyDispatchers.clear();
}

/** Derive the fallback environment variable / credential reference name for a provider ID. */
function envNameFor(providerId) {
  return 'DSH_GEMINI_' + String(providerId).toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_KEY';
}

/** Default retry policy for plugin-initiated Gemini requests (discovery / image generation). */
const DEFAULT_RETRY = Object.freeze({
  mode: 'normal',
  maxRetries: 3,
  initialDelayMs: 500,
  maxDelayMs: 8000,
  jitterRatio: 0.2
});

/** Normalize a retry policy object with validated bounds and defaults. */
function normalizeRetry(policy) {
  const p = policy && typeof policy === 'object' ? policy : {};
  const num = (v, fb, min) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : fb;
  };
  const initialDelayMs = num(p.initialDelayMs, DEFAULT_RETRY.initialDelayMs, 1);
  const maxDelayMs = Math.max(initialDelayMs, num(p.maxDelayMs, DEFAULT_RETRY.maxDelayMs, 1));
  return {
    mode: p.mode === 'always' ? 'always' : 'normal',
    maxRetries: Math.floor(num(p.maxRetries, DEFAULT_RETRY.maxRetries, 0)),
    initialDelayMs,
    maxDelayMs,
    jitterRatio: Math.min(1, num(p.jitterRatio, DEFAULT_RETRY.jitterRatio, 0))
  };
}

/** Convert a normalized plugin retry policy into `@deepseek-ai/dsh-llm` RetryPolicyConfig shape. */
function toDshRetryPolicyConfig(policy) {
  const cfg = normalizeRetry(policy);
  const backoff = {
    initialDelayMs: cfg.initialDelayMs,
    maxDelayMs: cfg.maxDelayMs,
    jitterRatio: cfg.jitterRatio
  };
  return cfg.mode === 'always'
    ? { mode: 'always', backoff }
    : { mode: 'normal', maxRetries: cfg.maxRetries, backoff };
}

/** Retry transient errors (network / 429 / 5xx) with exponential backoff and abort support. */
async function withRetry(policy, run, signal) {
  const cfg = normalizeRetry(policy);
  let attempt = 0;
  let delay = cfg.initialDelayMs;
  for (;;) {
    try {
      return await run(attempt);
    } catch (error) {
      if (signal && signal.aborted) throw error;
      const status = Number(error && error.status);
      const retryable = cfg.mode === 'always'
        || status === 429
        || status >= 500
        || !Number.isFinite(status);
      if (attempt >= cfg.maxRetries || !retryable) throw error;
      const wait = Math.min(cfg.maxDelayMs, delay) * (1 + Math.random() * cfg.jitterRatio);
      await new Promise((resolveWait, rejectWait) => {
        const timer = setTimeout(() => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolveWait();
        }, wait);
        const onAbort = () => {
          clearTimeout(timer);
          rejectWait(error);
        };
        if (signal) {
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
      delay = Math.min(cfg.maxDelayMs, delay * 2);
      attempt += 1;
    }
  }
}

/** Guard an async operation with a hard timeout and optional AbortSignal. */
function withTimeout(run, ms, signal) {
  return new Promise((resolveVal, rejectVal) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const error = new Error(`dsh-gemini-custom: image generation request timed out after ${ms}ms`);
      error.status = 504;
      rejectVal(error);
    }, ms);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const error = new Error('dsh-gemini-custom: request aborted');
      error.status = 499;
      rejectVal(error);
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    Promise.resolve()
      .then(run)
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolveVal(value);
      })
      .catch((error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        rejectVal(error);
      });
  });
}

async function loadProviders() {
  if (providersCache !== null) return providersCache;
  try {
    const raw = await readFile(PROVIDERS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    providersCache = (parsed && typeof parsed === 'object' && typeof parsed.providers === 'object' && parsed.providers)
      ? parsed.providers
      : {};
  } catch (e) {
    providersCache = {};
  }
  return providersCache;
}

async function saveProviders(providers) {
  providersCache = providers && typeof providers === 'object' ? providers : {};
  await mkdir(PLUGIN_DIR, { recursive: true });
  await writeFile(PROVIDERS_FILE, JSON.stringify({ version: 1, providers: providersCache }, null, 2) + '\n', 'utf8');
}

/** Merge static plugin config providers with GUI-managed providers (GUI entries take precedence). */
function getMergedProviders(staticProviders) {
  return { ...(staticProviders || {}), ...(providersCache || {}) };
}

async function loadImageModels() {
  if (imageModelsCache !== null) return imageModelsCache;
  try {
    const raw = await readFile(IMAGE_MODELS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.models)) {
      imageModelsCache = parsed.models.filter((m) => typeof m === 'string');
    } else if (parsed && parsed.models && typeof parsed.models === 'object') {
      imageModelsCache = Object.values(parsed.models).flat().filter((m) => typeof m === 'string');
    } else {
      imageModelsCache = [];
    }
  } catch (e) {
    imageModelsCache = [];
  }
  return imageModelsCache;
}

async function saveImageModels(models) {
  imageModelsCache = Array.isArray(models) ? models.filter((m) => typeof m === 'string') : [];
  await mkdir(PLUGIN_DIR, { recursive: true });
  await writeFile(IMAGE_MODELS_FILE, JSON.stringify({ version: 2, models: imageModelsCache }, null, 2) + '\n', 'utf8');
}

export const name = 'dsh-gemini-custom';
export const inject = ['llm', 'tools'];

export const Config = Schema.object({
  proxyURL: Schema.string().description('默认出站代理地址（支持 http://、https://、socks5://）；留空则沿用宿主环境代理或直连'),
  providers: Schema.dict(
    Schema.object({
      displayName: Schema.string().description('提供商显示名称'),
      baseURL: Schema.string().description('自定义 Gemini 接口地址，例如 https://generativelanguage.googleapis.com 或第三方代理地址'),
      proxyURL: Schema.string().description('该提供商专用的出站代理地址；留空则回退到插件默认代理'),
      apiKey: Schema.string().role('secret').description('Gemini API 密钥'),
      models: Schema.array(
        Schema.object({
          id: Schema.string().required().description('模型 ID，例如 gemini-2.5-pro、gemini-2.5-flash'),
          name: Schema.string().description('模型显示名称'),
          contextWindow: Schema.number().default(DEFAULT_CONTEXT_WINDOW).description('上下文窗口大小（token）'),
          maxTokens: Schema.number().default(DEFAULT_MAX_TOKENS).description('最大输出 token 数'),
          input: Schema.array(Schema.string()).default(['text', 'image']).description('支持的输入类型（text / image）')
        })
      ).description('自定义模型列表；留空时将在启动阶段尝试自动获取')
    })
  ).description('静态声明的自定义 Gemini 提供商配置'),
  audioTool: Schema.object({
    enabled: Schema.boolean().default(true).description('是否注册 gemini_audio 工具（支持上下文原生挂载与非 Gemini 路由独立回退）'),
    mode: Schema.union(['auto', 'context', 'standalone']).default('auto').description('音频工具模式：auto（Gemini 路由自动挂载进主上下文，非 Gemini 路由回退独立请求）/ context / standalone'),
    inlineContextAudio: Schema.boolean().default(true).description('是否自动将用户消息中的音频附件句柄、@音频路径与挂载结果以原生 inlineData 注入 Gemini 主上下文'),
    baseURL: Schema.string().description('工具专用 Gemini 接口地址；留空时回退到提供商配置或官方端点'),
    proxyURL: Schema.string().description('工具专用出站代理地址；留空则回退到提供商代理或插件默认代理'),
    apiKey: Schema.string().role('secret').description('工具专用 Gemini API 密钥；留空时回退到提供商配置'),
    provider: Schema.string().description('指定复用的提供商 ID；留空时自动选用首个已配置 API 密钥的提供商'),
    model: Schema.string().default(DEFAULT_AUDIO_MODEL).description('独立回退模式下默认使用的模型 ID'),
    prompt: Schema.string().default(DEFAULT_AUDIO_PROMPT).description('独立回退模式下随音频一并发送的默认提示词'),
    maxBytes: Schema.number().default(DEFAULT_MAX_BYTES).description('inlineData 允许的单个音频最大字节数'),
    maxTotalAudioBytes: Schema.number().default(DEFAULT_MAX_INLINE_AUDIO_TOTAL_BYTES).description('单次主请求允许内联音频的累计最大字节数'),
    allowedRoots: Schema.array(Schema.string()).description('允许读取的本地目录白名单；为空表示不限制路径'),
    timeoutMs: Schema.number().default(DEFAULT_AUDIO_TIMEOUT_MS).description('单次音频请求的超时时间（毫秒）')
  }).description('gemini_audio 工具与上下文原生音频配置'),
  imageGeneration: Schema.object({
    models: Schema.array(Schema.string()).description('启用原生生图的模型 ID 列表（仅对本插件管理的 Gemini 路由生效）'),
    responseModalities: Schema.array(Schema.string()).default(['TEXT', 'IMAGE']).description('原生生图请求的 responseModalities 配置'),
    maxImageBytes: Schema.number().default(DEFAULT_MAX_BYTES).description('单张生成图片允许的最大字节数')
  }).description('Gemini 原生生图配置')
});

/** Supported audio extensions and MIME types for Gemini `inlineData` (`audio/mp3` per Gemini API spec). */
const AUDIO_MIME_TYPES = Object.freeze({
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.mp3': 'audio/mp3',
  '.mpeg': 'audio/mp3',
  '.mpga': 'audio/mp3',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.aac': 'audio/aac',
  '.m4a': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.amr': 'audio/amr'
});

const AUDIO_EXT_PATTERN = Object.keys(AUDIO_MIME_TYPES).map((k) => k.slice(1)).join('|');

/** Check whether a file path is within the configured root allowlist (empty list allows all paths). */
function isPathAllowed(filePath, roots) {
  if (!Array.isArray(roots) || roots.length === 0) return true;
  const abs = resolve(filePath);
  return roots.some((root) => {
    const base = resolve(root);
    return abs === base || abs.startsWith(base + sep);
  });
}

/** Validate that a string is a syntactically valid HTTP or HTTPS URL. */
function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

/** Format `gemini_audio` structured output into readable text for model and UI display. */
function formatAudioOutput(value) {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const lines = [];
  if (typeof value.text === 'string') lines.push(value.text);
  const meta = [];
  if (value.mode) meta.push(`mode=${value.mode}`);
  if (value.model) meta.push(`model=${value.model}`);
  if (value.fileName) meta.push(`file=${value.fileName}`);
  if (value.mimeType) meta.push(`mime=${value.mimeType}`);
  if (typeof value.bytes === 'number') meta.push(`bytes=${value.bytes}`);
  if (typeof value.audioTokens === 'number') meta.push(`audioTokens=${value.audioTokens}`);
  if (typeof value.totalTokens === 'number') meta.push(`totalTokens=${value.totalTokens}`);
  if (meta.length) lines.push(`[gemini_audio ${meta.join(', ')}]`);
  return lines.join('\n');
}

function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Match Gemini 3+ models that accept multimodal `functionResponse.parts`. */
function supportsMultimodalFunctionResponse(modelId) {
  return /gemini-(?:[3-9]|\d{2,})(?:\.\d+)?/i.test(String(modelId || ''));
}

/**
 * Fill missing `thoughtSignature` on unsigned `model` `functionCall` turns using
 * Google's official bypass sentinel (`skip_thought_signature_validator`) so synthetic
 * plugin history or cross-model switches do not fail Vertex/Gemini 3+ validation.
 * Genuine Gemini-issued signatures are never overwritten.
 */
function ensureThoughtSignatures(contents) {
  if (!Array.isArray(contents)) return contents;
  for (const content of contents) {
    if (!content || content.role !== 'model' || !Array.isArray(content.parts)) continue;
    const fcParts = content.parts.filter((p) => p && typeof p === 'object' && p.functionCall);
    if (fcParts.length === 0) continue;
    const hasAnySignature = fcParts.some((p) => typeof p.thoughtSignature === 'string' && p.thoughtSignature.length > 0);
    if (!hasAnySignature) {
      fcParts[0].thoughtSignature = SKIP_THOUGHT_SIGNATURE;
    }
  }
  return contents;
}

/** Small LRU cache for base64-encoded inline audio files keyed by absolute path. */
const audioInlineCache = new Map();
let audioInlineCacheBytes = 0;

function evictAudioInlineCache() {
  while (audioInlineCache.size > AUDIO_CACHE_MAX_ENTRIES || audioInlineCacheBytes > AUDIO_CACHE_MAX_BYTES) {
    const oldestKey = audioInlineCache.keys().next().value;
    if (oldestKey === undefined) break;
    const entry = audioInlineCache.get(oldestKey);
    audioInlineCache.delete(oldestKey);
    if (entry) audioInlineCacheBytes = Math.max(0, audioInlineCacheBytes - entry.size);
  }
}

function probeAudioDurationSec(absPath) {
  return new Promise((resolveDone) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', absPath],
      { timeout: 5000, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) return resolveDone(null);
        const val = Number.parseFloat(String(stdout || '').trim());
        resolveDone(Number.isFinite(val) && val > 0 ? val : null);
      }
    );
  });
}

function runFfmpegToMp3Buffer(absPath, { bitrateKbps, sampleRate, mono, maxOutputBytes }) {
  return new Promise((resolveDone) => {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', absPath,
      '-vn', '-sn', '-dn',
      '-c:a', 'libmp3lame',
      '-b:a', `${bitrateKbps}k`,
      '-ar', String(sampleRate),
      ...(mono ? ['-ac', '1'] : []),
      '-f', 'mp3',
      'pipe:1'
    ];
    let child;
    try {
      child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolveDone({ ok: false, reason: err?.code === 'ENOENT' ? 'ffmpeg_missing' : 'ffmpeg_failed', detail: String(err?.message || err) });
    }
    const chunks = [];
    let totalBytes = 0;
    let stderrText = '';
    let settled = false;
    let exceeded = false;
    const hardLimit = maxOutputBytes + 512 * 1024;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveDone(result);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
      finish({ ok: false, reason: 'ffmpeg_timeout', detail: `ffmpeg timed out after ${FFMPEG_TIMEOUT_MS}ms` });
    }, FFMPEG_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();

    child.stdout.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > hardLimit) {
        exceeded = true;
        try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderrText.length < 1024) stderrText += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      finish({
        ok: false,
        reason: err?.code === 'ENOENT' ? 'ffmpeg_missing' : 'ffmpeg_failed',
        detail: err?.code === 'ENOENT' ? 'ffmpeg not found in PATH' : String(err?.message || err)
      });
    });
    child.on('close', (code) => {
      if (exceeded) {
        return finish({ ok: false, reason: 'exceeds_max_bytes', detail: `transcoded output exceeded ${formatByteSize(maxOutputBytes)}` });
      }
      if (code !== 0) {
        return finish({ ok: false, reason: 'ffmpeg_failed', detail: stderrText.trim() || `ffmpeg exited with code ${code}` });
      }
      const buffer = Buffer.concat(chunks, totalBytes);
      if (buffer.length === 0) {
        return finish({ ok: false, reason: 'ffmpeg_failed', detail: 'ffmpeg produced empty output' });
      }
      if (buffer.length > maxOutputBytes) {
        return finish({ ok: false, reason: 'exceeds_max_bytes', detail: `transcoded size ${formatByteSize(buffer.length)} exceeds ${formatByteSize(maxOutputBytes)}` });
      }
      finish({ ok: true, buffer, mimeType: 'audio/mp3', bitrateKbps });
    });
  });
}

async function transcodeAudioWithFfmpeg(absPath, targetBytes, maxBytes, logger) {
  const durationSec = await probeAudioDurationSec(absPath);
  let plan;
  if (durationSec && durationSec > 0) {
    const budgetKbps = Math.floor((targetBytes * 8 * 0.90) / (durationSec * 1000));
    if (budgetKbps < 16) {
      return {
        ok: false,
        reason: 'duration_too_long',
        detail: `audio duration (${Math.round(durationSec)}s) cannot fit under ${formatByteSize(maxBytes)}`
      };
    }
    if (budgetKbps >= 96) {
      plan = { bitrateKbps: 96, sampleRate: 24000, mono: false };
    } else if (budgetKbps >= 64) {
      plan = { bitrateKbps: 64, sampleRate: 24000, mono: false };
    } else {
      plan = { bitrateKbps: Math.min(64, budgetKbps), sampleRate: 16000, mono: true };
    }
  } else {
    plan = { bitrateKbps: 64, sampleRate: 24000, mono: false };
  }

  let res = await runFfmpegToMp3Buffer(absPath, { ...plan, maxOutputBytes: maxBytes });
  if (!res.ok && res.reason === 'exceeds_max_bytes' && plan.bitrateKbps > 32) {
    res = await runFfmpegToMp3Buffer(absPath, { bitrateKbps: 32, sampleRate: 16000, mono: true, maxOutputBytes: maxBytes });
  }
  if (res.ok && logger && typeof logger.info === 'function') {
    logger.info(`transcoded inline audio "${basename(absPath)}" via ffmpeg (${res.bitrateKbps}k mp3, ${formatByteSize(res.buffer.length)})`);
  }
  return res;
}

async function readAudioInlineDataResult(filePath, {
  maxBytes = DEFAULT_MAX_BYTES,
  allowedRoots = [],
  transcodeThresholdBytes = DEFAULT_TRANSCODE_THRESHOLD_BYTES,
  logger
} = {}) {
  const absPath = resolve(filePath);
  const origMimeType = AUDIO_MIME_TYPES[extname(absPath).toLowerCase()];
  if (!origMimeType) return { status: 'missing' };
  if (!isPathAllowed(absPath, allowedRoots)) {
    return { status: 'skipped', absPath, reason: 'outside_allowed_roots', detail: 'path is outside allowedRoots' };
  }
  let info;
  try {
    info = await stat(absPath);
  } catch (e) {
    return { status: 'missing' };
  }
  if (!info.isFile()) return { status: 'missing' };
  if (info.size <= 0) {
    return { status: 'skipped', absPath, reason: 'empty_file', size: 0, detail: 'file is empty' };
  }

  const cached = audioInlineCache.get(absPath);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.originalSize === info.size
    && cached.maxBytes === maxBytes && cached.transcodeThresholdBytes === transcodeThresholdBytes) {
    audioInlineCache.delete(absPath);
    audioInlineCache.set(absPath, cached);
    return {
      status: 'ok',
      audio: {
        absPath,
        mimeType: cached.mimeType,
        data: cached.data,
        size: cached.size,
        originalSize: cached.originalSize,
        transcoded: cached.transcoded,
        bitrateKbps: cached.bitrateKbps
      }
    };
  }

  let raw;
  let mimeType = origMimeType;
  let transcoded = false;
  let bitrateKbps;
  const effectiveThreshold = Number.isFinite(transcodeThresholdBytes) && transcodeThresholdBytes > 0
    ? Math.min(transcodeThresholdBytes, maxBytes)
    : maxBytes;
  const shouldTranscode = info.size > maxBytes || info.size > effectiveThreshold;

  if (shouldTranscode) {
    if (info.size > MAX_RAW_AUDIO_BYTES) {
      const detail = `${formatByteSize(info.size)} exceeds maximum raw audio limit (${formatByteSize(MAX_RAW_AUDIO_BYTES)})`;
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`skipping inline audio "${basename(absPath)}": ${detail}`);
      }
      return { status: 'skipped', absPath, reason: 'exceeds_max_bytes', size: info.size, detail };
    }
    const targetBytes = Math.min(DEFAULT_TRANSCODE_TARGET_BYTES, Math.max(1024 * 1024, Math.floor(maxBytes * 0.85)));
    const tx = await transcodeAudioWithFfmpeg(absPath, targetBytes, maxBytes, logger);
    if (tx.ok && (info.size > maxBytes || tx.buffer.length < info.size)) {
      raw = tx.buffer;
      mimeType = tx.mimeType;
      transcoded = true;
      bitrateKbps = tx.bitrateKbps;
    } else if (info.size > maxBytes) {
      const detail = `exceeds maxBytes=${formatByteSize(maxBytes)} and auto-transcode failed (${tx.detail || tx.reason})`;
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`skipping inline audio "${basename(absPath)}" (${formatByteSize(info.size)}): ${detail}`);
      }
      return { status: 'skipped', absPath, reason: 'exceeds_max_bytes', size: info.size, detail };
    } else {
      // File fits under maxBytes and ffmpeg was unavailable or did not shrink it: use original bytes.
      raw = await readFile(absPath);
    }
  } else {
    raw = await readFile(absPath);
  }

  const data = raw.toString('base64');
  const size = raw.length;
  if (cached) {
    audioInlineCacheBytes = Math.max(0, audioInlineCacheBytes - cached.size);
    audioInlineCache.delete(absPath);
  }
  if (size <= AUDIO_CACHE_MAX_BYTES) {
    audioInlineCache.set(absPath, {
      mtimeMs: info.mtimeMs,
      originalSize: info.size,
      maxBytes,
      transcodeThresholdBytes,
      size,
      mimeType,
      data,
      transcoded,
      bitrateKbps
    });
    audioInlineCacheBytes += size;
    evictAudioInlineCache();
  }
  return {
    status: 'ok',
    audio: { absPath, mimeType, data, size, originalSize: info.size, transcoded, bitrateKbps }
  };
}

async function readAudioInlineData(filePath, opts = {}) {
  const res = await readAudioInlineDataResult(filePath, opts);
  return res.status === 'ok' ? res.audio : null;
}

function unquoteJsonFragment(fragment) {
  try {
    return JSON.parse('"' + fragment + '"');
  } catch (e) {
    return fragment;
  }
}

/**
 * Resolve the authoritative workspace CWD for a DSH session via `sessions` / `agents` services.
 * Works even when prompt-rewriting plugins (e.g. persona-hindsight) filter `<system-reminder>`
 * runtime context blocks out of `params.contents`.
 */
function resolveSessionCwd(ctx, sessionId) {
  if (!ctx || !sessionId) return undefined;
  const sid = String(sessionId);
  const readFromSession = (session) => {
    if (!session) return undefined;
    try {
      const proj = typeof session.projection === 'function' ? session.projection('workingDirectory') : undefined;
      if (typeof proj === 'string' && proj.trim()) return proj;
    } catch (e) { /* ignore */ }
    const headerCwd = session.header?.cwd;
    return typeof headerCwd === 'string' && headerCwd.trim() ? headerCwd : undefined;
  };
  const scopes = [ctx, ctx.root].filter((c, i, arr) => c && typeof c.get === 'function' && arr.indexOf(c) === i);
  for (const scope of scopes) {
    try {
      const sessions = scope.get('sessions');
      const found = sessions && typeof sessions.get === 'function' ? sessions.get(sid) : undefined;
      const hit = readFromSession(found);
      if (hit) return hit;
    } catch (e) { /* ignore */ }
    try {
      const agents = scope.get('agents');
      const agent = agents && typeof agents.get === 'function' ? agents.get(sid) : undefined;
      const hit = readFromSession(agent && agent.session);
      if (hit) return hit;
    } catch (e) { /* ignore */ }
  }
  return undefined;
}

/** Extract DSH session workspace CWD from authoritative session lookup or `<system-reminder>` text. */
function extractWorkspaceCwd(contents, preferredCwd, systemInstruction) {
  if (typeof preferredCwd === 'string' && preferredCwd.trim()) return preferredCwd.trim();
  const cwdRe = /Current working directory:\s*"((?:\\.|[^"\\])+)"/;
  if (Array.isArray(contents)) {
    for (let i = contents.length - 1; i >= 0; i -= 1) {
      const parts = contents[i]?.parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (typeof part?.text !== 'string') continue;
        const m = cwdRe.exec(part.text);
        if (m && m[1]) return unquoteJsonFragment(m[1]);
      }
    }
  }
  if (typeof systemInstruction === 'string') {
    const m = cwdRe.exec(systemInstruction);
    if (m && m[1]) return unquoteJsonFragment(m[1]);
  }
  return process.cwd();
}

/** Extract audio file paths from DSH `FileBlock` handles and explicit `@path` / `@"path"` tokens. */
function extractAudioPathsFromText(text, cwd) {
  if (typeof text !== 'string' || !text) return [];
  const results = [];
  const seen = new Set();
  const pushCandidate = (rawPath) => {
    const cleaned = String(rawPath || '').trim();
    if (!cleaned) return;
    const ext = extname(cleaned).toLowerCase();
    if (!AUDIO_MIME_TYPES[ext]) return;
    const absPath = resolve(cwd || process.cwd(), cleaned);
    if (seen.has(absPath)) return;
    seen.add(absPath);
    results.push(absPath);
  };

  // 1. DSH FileBlock handle text produced by `fileHandleText()`
  const handleRe = /\[File\s+"(?:\\.|[^"\\])*"\s+\(\d+\s+bytes,\s+sha256:[0-9a-f]+\):\s+verbatim read-only copy saved at\s+"((?:\\.|[^"\\])*)"\./gi;
  let m;
  while ((m = handleRe.exec(text)) !== null) {
    pushCandidate(unquoteJsonFragment(m[1]));
  }

  // 2. Quoted @"path with spaces.mp3" references
  const quotedAtRe = /@"((?:\\.|[^"\\])+)"/g;
  while ((m = quotedAtRe.exec(text)) !== null) {
    pushCandidate(unquoteJsonFragment(m[1]));
  }

  // 3. Unquoted @path.ext references (allows CJK punctuation & symbols inside filenames such as `？`, `！`, `…`, `♥`)
  const plainAtRe = new RegExp(
    `(?:^|[\\s([{"'‘“（【])@([^\\s"'\`<>\\[\\]{}]+?\\.(?:${AUDIO_EXT_PATTERN}))(?=$|[\\s"'\`<>()\\[\\]{},;:!?，。！？、；：）】”’]|\\.(?![a-zA-Z0-9_-]))`,
    'gi'
  );
  while ((m = plainAtRe.exec(text)) !== null) {
    pushCandidate(m[1]);
  }

  return results;
}

/** Extract mounted audio file paths from `gemini_audio` context-mount tool outputs. */
function extractAudioMountsFromText(text) {
  if (typeof text !== 'string' || !text.includes(AUDIO_MOUNT_TAG)) return [];
  const results = [];
  const seen = new Set();
  const re = new RegExp(`\\[${AUDIO_MOUNT_TAG}\\s+path="((?:\\\\.|[^"\\\\])*)"(?:\\s+mime="([^"]*)")?(?:\\s+bytes=\\d+)?\\]`, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const absPath = resolve(unquoteJsonFragment(m[1]));
    if (!AUDIO_MIME_TYPES[extname(absPath).toLowerCase()] || seen.has(absPath)) continue;
    seen.add(absPath);
    results.push(absPath);
  }
  return results;
}

/** Recursively collect string leaves (also parsing JSON-encoded strings) from a tool response value. */
function collectStringsFromValue(value, out, depth = 0) {
  if (depth > 6 || value == null) return;
  if (typeof value === 'string') {
    out.push(value);
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        collectStringsFromValue(JSON.parse(trimmed), out, depth + 1);
      } catch (e) { /* ignore non-JSON */ }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsFromValue(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) collectStringsFromValue(v, out, depth + 1);
  }
}

/**
 * Inject native Gemini audio `{ inlineData: { mimeType, data } }` parts into `contents`
 * for uploaded DSH audio file handles, explicit `@audio` references (both in user messages
 * and inside plugin-wrapped `functionResponse` payloads), and `gemini_audio` context-mount
 * tool responses. Allocates the byte budget from newest turns backwards so recent audio
 * always fits within inline payload limits.
 */
async function injectInlineAudio(contents, opts = {}) {
  if (!Array.isArray(contents) || contents.length === 0) return contents;
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : DEFAULT_MAX_BYTES;
  const maxTotalBytes = Number.isFinite(opts.maxTotalBytes) && opts.maxTotalBytes > 0
    ? opts.maxTotalBytes : DEFAULT_MAX_INLINE_AUDIO_TOTAL_BYTES;
  const allowedRoots = Array.isArray(opts.allowedRoots) ? opts.allowedRoots : [];
  const cwd = extractWorkspaceCwd(contents, opts.sessionCwd, opts.systemInstruction);
  const multimodalFn = typeof opts.multimodalFunctionResponse === 'boolean'
    ? opts.multimodalFunctionResponse
    : supportsMultimodalFunctionResponse(opts.modelId);

  // Collect candidate targets across turns
  const candidates = [];
  for (let ci = 0; ci < contents.length; ci += 1) {
    const content = contents[ci];
    if (!content || content.role !== 'user' || !Array.isArray(content.parts)) continue;
    const turnSeen = new Set();
    for (let pi = 0; pi < content.parts.length; pi += 1) {
      const part = content.parts[pi];
      if (typeof part?.text === 'string') {
        const paths = extractAudioPathsFromText(part.text, cwd);
        for (const absPath of paths) {
          if (turnSeen.has(absPath)) continue;
          turnSeen.add(absPath);
          candidates.push({ kind: 'user', ci, pi, absPath });
        }
      } else if (part?.functionResponse) {
        const outText = typeof part.functionResponse.response?.output === 'string'
          ? part.functionResponse.response.output : '';
        const mountPaths = extractAudioMountsFromText(outText);
        for (const absPath of mountPaths) {
          if (turnSeen.has(absPath)) continue;
          turnSeen.add(absPath);
          candidates.push({ kind: 'fn', source: 'mount', ci, pi, absPath });
        }
        const texts = [];
        collectStringsFromValue(part.functionResponse.response, texts);
        for (const t of texts) {
          const refPaths = extractAudioPathsFromText(t, cwd);
          for (const absPath of refPaths) {
            if (turnSeen.has(absPath)) continue;
            turnSeen.add(absPath);
            candidates.push({ kind: 'fn', source: 'ref', ci, pi, absPath });
          }
        }
      }
    }
  }

  if (candidates.length === 0) return contents;

  // Read and budget from most recent candidate backwards
  let usedBytes = 0;
  const accepted = [];
  const skipped = [];
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const cand = candidates[i];
    const res = await readAudioInlineDataResult(cand.absPath, { maxBytes, allowedRoots, logger: opts.logger });
    if (res.status === 'missing') continue;
    if (res.status === 'skipped') {
      skipped.push({ ...cand, skipped: true, reason: res.reason, detail: res.detail, size: res.size });
      continue;
    }
    const audio = res.audio;
    if (usedBytes + audio.size > maxTotalBytes) {
      if (opts.logger && typeof opts.logger.warn === 'function') {
        opts.logger.warn(`skipping older inline audio "${basename(audio.absPath)}" to stay within maxTotalAudioBytes=${maxTotalBytes}`);
      }
      skipped.push({
        ...cand,
        skipped: true,
        reason: 'total_budget_exceeded',
        size: audio.size,
        detail: `exceeds total inline audio budget (${formatByteSize(maxTotalBytes)})`
      });
      continue;
    }
    usedBytes += audio.size;
    accepted.push({ ...cand, audio });
  }
  if (accepted.length === 0 && skipped.length === 0) return contents;

  // Group accepted and skipped audio items by turn index (preserving original order)
  const byTurn = new Map();
  for (const item of [...accepted.reverse(), ...skipped.reverse()]) {
    if (!byTurn.has(item.ci)) byTurn.set(item.ci, []);
    byTurn.get(item.ci).push(item);
  }

  const nextContents = [];
  for (let ci = 0; ci < contents.length; ci += 1) {
    const content = contents[ci];
    const items = byTurn.get(ci);
    if (!items || !content || !Array.isArray(content.parts)) {
      nextContents.push(content);
      continue;
    }
    const nextParts = content.parts.map((p) => (p && p.functionResponse
      ? {
        ...p,
        functionResponse: {
          ...p.functionResponse,
          ...(p.functionResponse.response && typeof p.functionResponse.response === 'object'
            ? { response: { ...p.functionResponse.response } }
            : {}),
          ...(Array.isArray(p.functionResponse.parts) ? { parts: [...p.functionResponse.parts] } : {})
        }
      }
      : p));
    const trailingUserParts = [];
    for (const item of items) {
      if (item.skipped) {
        const sizeNote = Number.isFinite(item.size) && item.size > 0 ? ` (${formatByteSize(item.size)})` : '';
        const skipPart = {
          text: `[Inline audio skipped: "${basename(item.absPath)}"${sizeNote} — ${item.detail}.]`
        };
        const hasFnResp = nextParts.some((p) => p && p.functionResponse);
        if (item.kind === 'user' && !hasFnResp) {
          nextParts.push(skipPart);
        } else if (item.kind === 'fn' && multimodalFn && nextParts[item.pi]?.functionResponse?.response && typeof nextParts[item.pi].functionResponse.response === 'object') {
          const resp = nextParts[item.pi].functionResponse.response;
          resp.inline_audio_skipped = Array.isArray(resp.inline_audio_skipped)
            ? resp.inline_audio_skipped.concat([skipPart.text]) : [skipPart.text];
        } else {
          trailingUserParts.push(skipPart);
        }
        continue;
      }
      const inlinePart = { inlineData: { mimeType: item.audio.mimeType, data: item.audio.data } };
      const sizeMeta = item.audio.transcoded && item.audio.originalSize
        ? `${item.audio.mimeType}, ${formatByteSize(item.audio.size)}, transcoded from ${formatByteSize(item.audio.originalSize)}`
        : `${item.audio.mimeType}, ${formatByteSize(item.audio.size)}`;
      const hintPart = {
        text: `[Inline audio attached: "${basename(item.audio.absPath)}" (${sizeMeta}) — listen directly to this audio in context.]`
      };
      if (item.kind === 'user') {
        const hasFnResp = nextParts.some((p) => p && p.functionResponse);
        if (hasFnResp) {
          trailingUserParts.push(hintPart, inlinePart);
        } else {
          nextParts.push(hintPart, inlinePart);
        }
      } else if (item.kind === 'fn') {
        if (multimodalFn && nextParts[item.pi]?.functionResponse) {
          const fnResp = nextParts[item.pi].functionResponse;
          fnResp.parts = Array.isArray(fnResp.parts) ? fnResp.parts.concat([inlinePart]) : [inlinePart];
          if (item.source === 'ref' && fnResp.response && typeof fnResp.response === 'object') {
            fnResp.response.inline_audio = Array.isArray(fnResp.response.inline_audio)
              ? fnResp.response.inline_audio.concat([hintPart.text]) : [hintPart.text];
          }
        } else {
          trailingUserParts.push(hintPart, inlinePart);
        }
      }
    }
    nextContents.push({ ...content, parts: nextParts });
    if (trailingUserParts.length > 0) {
      nextContents.push({ role: 'user', parts: trailingUserParts });
    }
  }
  if (accepted.length > 0 && opts.logger && typeof opts.logger.info === 'function') {
    opts.logger.info(`injected ${accepted.length} inline audio file(s) (${formatByteSize(usedBytes)}) into Gemini context`);
  }
  return nextContents;
}

/** Unified Gemini payload enhancer shared by `pi-ai` `onPayload` and native image generation. */
async function enhanceGeminiPayload(params, model, opts = {}) {
  if (!params || !Array.isArray(params.contents)) return params;
  const cloned = params.contents.map((c) => (c && Array.isArray(c.parts)
    ? { ...c, parts: c.parts.map((p) => (p && typeof p === 'object' ? { ...p } : p)) }
    : c));
  ensureThoughtSignatures(cloned);
  const sysText = typeof params.config?.systemInstruction === 'string'
    ? params.config.systemInstruction : undefined;
  const finalContents = opts.inlineContextAudio === false
    ? cloned
    : await injectInlineAudio(cloned, {
      modelId: model?.id || params.model,
      multimodalFunctionResponse: opts.multimodalFunctionResponse,
      maxBytes: opts.maxBytes,
      maxTotalBytes: opts.maxTotalBytes,
      allowedRoots: opts.allowedRoots,
      sessionCwd: opts.sessionCwd,
      systemInstruction: sysText,
      logger: opts.logger
    });
  return { ...params, contents: finalContents };
}

/**
 * Resolve `{ baseURL, apiKey, proxyURL }` for `gemini_audio`.
 * Precedence: audioTool overrides > selected or first configured provider > plugin defaults.
 */
function resolveAudioEndpoint(cfg, providers, defaultProxyUrl) {
  const entries = Object.entries(providers || {});
  let chosen = null;
  if (cfg.provider && providers[cfg.provider]) {
    chosen = [cfg.provider, providers[cfg.provider]];
  } else if (!cfg.apiKey || !cfg.baseURL || !cfg.proxyURL) {
    chosen = entries.find(([, p]) => p && p.apiKey) || null;
  }
  const baseURL = cfg.baseURL
    || (chosen ? chosen[1].baseURL : null)
    || DEFAULT_BASE_URL;
  const apiKey = cfg.apiKey
    || (chosen ? chosen[1].apiKey : null)
    || '';
  const proxyURL = normalizeProxyUrl(cfg.proxyURL)
    || (chosen ? normalizeProxyUrl(chosen[1].proxyURL) : '')
    || normalizeProxyUrl(defaultProxyUrl);
  return { baseURL: normalizeGeminiBaseUrl(baseURL), apiKey, proxyURL };
}

/** Extract text content and AUDIO/total token metadata from a Gemini `generateContent` response. */
function parseAudioResponse(data) {
  let text = '';
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (typeof part?.text === 'string') text += part.text;
    }
  }
  let audioTokens;
  let totalTokens;
  const usage = data?.usageMetadata;
  if (usage && typeof usage === 'object') {
    if (typeof usage.totalTokenCount === 'number') totalTokens = usage.totalTokenCount;
    const details = usage.promptTokensDetails;
    if (Array.isArray(details)) {
      const audio = details.find((d) => d && d.modality === 'AUDIO');
      if (audio && typeof audio.tokenCount === 'number') audioTokens = audio.tokenCount;
    }
  }
  return { text, audioTokens, totalTokens };
}

/** Detect the MIME type of a stored image attachment via metadata or magic bytes. */
function detectImageMime(stored, attachment) {
  const candidate = stored?.mediaType || stored?.mimeType || attachment?.mediaType || attachment?.mimeType;
  if (typeof candidate === 'string' && candidate.startsWith('image/')) return candidate;
  const buf = stored?.data ? Buffer.from(stored.data) : null;
  if (buf && buf.length >= 4) {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  }
  return 'image/png';
}

const IMAGE_EXT_BY_MIME = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
});

/** Combine `options.system` with leading `system` history messages for `systemInstruction`. */
function extractSystemInstruction(options) {
  const parts = [];
  if (typeof options.system === 'string' && options.system.trim()) parts.push(options.system);
  for (const msg of (options.messages || [])) {
    if (msg.role !== 'system') break;
    const text = (msg.content || [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    if (text.trim()) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

/**
 * Convert DSH `RequestMessage[]` into `@google/genai` `contents`.
 * Resolves durable `ImageBlock` attachments to `inlineData` for multi-turn image editing,
 * preserves `toolCallId -> toolName` correlation, and respects offloaded image markers.
 */
async function toGeminiContents(messages, attachments) {
  const contents = [];
  const toolNames = new Map();
  for (const msg of messages) {
    if (msg.role === 'system' || msg.role === 'developer') continue;
    if (msg.role === 'tool') {
      const responseParts = [];
      for (const block of (msg.content || [])) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          responseParts.push({ text: block.text });
        }
      }
      const toolName = (msg.toolCallId && toolNames.get(msg.toolCallId)) || msg.toolName || 'tool';
      contents.push({
        role: 'user',
        parts: [{
          functionResponse: {
            name: toolName,
            response: { output: responseParts.map((p) => p.text || '').join('\n') }
          }
        }]
      });
      continue;
    }
    const role = msg.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    for (const block of (msg.content || [])) {
      if (block.type === 'text') {
        if (typeof block.text === 'string' && block.text.length > 0) parts.push({ text: block.text });
      } else if (block.type === 'image') {
        if (block.offloaded === true) {
          parts.push({ text: '[image offloaded]' });
        } else if (attachments) {
          try {
            const stored = await attachments.readImage(block.attachment);
            const mimeType = detectImageMime(stored, block.attachment);
            parts.push({ inlineData: { mimeType, data: Buffer.from(stored.data).toString('base64') } });
          } catch (e) {
            parts.push({ text: '[image unavailable]' });
          }
        }
      } else if (block.type === 'tool-call') {
        if (block.id && block.name) toolNames.set(block.id, block.name);
        parts.push({ functionCall: { name: block.name, args: safeParseJson(block.arguments) } });
      }
    }
    if (parts.length === 0) continue;
    contents.push({ role, parts });
  }
  return contents;
}

function safeParseJson(text) {
  if (typeof text !== 'string') return {};
  try { return JSON.parse(text); } catch { return {}; }
}

/** Map an upstream/network failure into a typed DSH `LlmError` when `LlmError` is provided. */
function classifyGeminiError(err, LlmError) {
  if (!LlmError || err instanceof LlmError) return err;
  const msg = String((err && err.message) || err || 'Gemini request failed');
  const status = Number(err && err.status);
  let code = 'UNKNOWN';
  if (status === 401 || status === 403 || /\b(?:401|403)\b/.test(msg)) code = 'AUTH';
  else if (status === 429 || /rate.?limit/i.test(msg)) code = 'RATE_LIMIT';
  else if (status === 504 || status === 408 || /timed?\s*out|timeout/i.test(msg)) code = 'TIMEOUT';
  else if (status >= 500 && status <= 599) code = 'SERVER';
  else if (status === 400 || status === 413) code = 'INVALID_REQUEST';
  else if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network/i.test(msg)) code = 'TRANSPORT';
  return new LlmError(msg, code, {
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
    cause: err
  });
}

/**
 * Native Gemini image generation stream via `@google/genai` `generateContent`.
 * Yields DSH-compliant `StreamChunk` items (`text`, `image`, `usage`, `finish`).
 */
async function* geminiImageStream(resolveProviderConn, ctx, cfg, provider, model, options, attributionHeaders, LlmError) {
  const { GoogleGenAI } = await import('@google/genai');

  const conn = await resolveProviderConn(provider);
  const apiKey = conn.apiKey;
  const baseURL = conn.baseURL;
  if (!apiKey) {
    const err = new Error(`dsh-gemini-custom: no API key configured for provider "${provider}"`);
    throw LlmError ? new LlmError(err.message, 'MISSING_CREDENTIAL') : err;
  }

  const httpOptions = {
    baseUrl: geminiVersionedBaseUrl(baseURL),
    apiVersion: '',
    timeout: DEFAULT_AUDIO_TIMEOUT_MS,
    ...(typeof attributionHeaders === 'function' ? { headers: attributionHeaders() } : {})
  };
  const ai = new GoogleGenAI({ apiKey, httpOptions });

  const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined;
  const rawContents = await toGeminiContents(options.messages || [], attachments);
  const liveAudioCfg = ctx.__geminiAudioCfg || {};
  const enhanced = await enhanceGeminiPayload(
    { model, contents: rawContents },
    { id: model },
    {
      inlineContextAudio: liveAudioCfg.inlineContextAudio !== false,
      maxBytes: liveAudioCfg.maxBytes,
      maxTotalBytes: liveAudioCfg.maxTotalAudioBytes,
      allowedRoots: liveAudioCfg.allowedRoots,
      sessionCwd: resolveSessionCwd(ctx, options.sessionId),
      logger: ctx.logger ? ctx.logger('dsh-gemini-custom') : console
    }
  );
  const contents = enhanced.contents;

  const genConfig = {
    responseModalities: Array.isArray(cfg.responseModalities) && cfg.responseModalities.length
      ? cfg.responseModalities : ['TEXT', 'IMAGE']
  };
  const systemInstruction = extractSystemInstruction(options);
  if (systemInstruction) genConfig.systemInstruction = systemInstruction;
  if (typeof options.temperature === 'number') genConfig.temperature = options.temperature;
  if (typeof options.maxTokens === 'number') genConfig.maxOutputTokens = options.maxTokens;

  let response;
  try {
    const policy = conn.retryPolicy || cfg.retryPolicy;
    const controller = new AbortController();
    const outer = options.signal;
    const onOuterAbort = () => { try { controller.abort(); } catch (e) { /* ignore */ } };
    if (outer) {
      if (outer.aborted) controller.abort();
      else outer.addEventListener('abort', onOuterAbort, { once: true });
    }
    try {
      response = await withTimeout(
        () => runWithProxy(conn.proxyURL, () => withRetry(policy, () => ai.models.generateContent({
          model,
          contents,
          config: Object.assign({}, genConfig, { abortSignal: controller.signal })
        }), controller.signal), conn.baseURL),
        DEFAULT_IMAGE_TIMEOUT_MS,
        controller.signal
      );
    } catch (err) {
      if (err && err.status === 504) {
        try { controller.abort(); } catch (e) { /* ignore */ }
      }
      throw err;
    } finally {
      if (outer) outer.removeEventListener('abort', onOuterAbort);
    }
  } catch (err) {
    if (options.signal?.aborted) {
      yield {
        type: 'finish',
        reason: { kind: 'aborted', failure: { message: 'dsh-gemini-custom: image generation aborted', code: 'ABORTED' } }
      };
      return;
    }
    throw classifyGeminiError(err, LlmError);
  }
  if (options.signal?.aborted) {
    yield {
      type: 'finish',
      reason: { kind: 'aborted', failure: { message: 'dsh-gemini-custom: image generation aborted', code: 'ABORTED' } }
    };
    return;
  }

  let index = 0;
  const candidates = Array.isArray(response?.candidates) ? response.candidates : [];
  const parts = candidates[0]?.content?.parts || [];
  for (const part of parts) {
    if (Number.isFinite(part?.text) || typeof part?.text === 'string') {
      const text = String(part.text);
      if (text) {
        yield { type: 'block-start', index, blockType: 'text' };
        yield { type: 'text-delta', index, text };
        yield { type: 'block-end', index, block: { type: 'text', text } };
        index += 1;
      }
    }
    const inline = part?.inlineData || part?.inline_data;
    if (inline && typeof inline.data === 'string') {
      const bytes = Buffer.from(inline.data, 'base64');
      const maxBytes = Number.isFinite(cfg.maxImageBytes) ? cfg.maxImageBytes : DEFAULT_MAX_BYTES;
      if (bytes.length <= maxBytes && attachments && typeof attachments.saveImage === 'function') {
        const mime = String(inline.mimeType || inline.mime_type || 'image/png');
        const mediaType = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime) ? mime : 'image/png';
        const ext = IMAGE_EXT_BY_MIME[mediaType] || 'png';
        const ref = await attachments.saveImage({ data: bytes, mediaType, name: `generated.${ext}` });
        yield { type: 'block-start', index, blockType: 'image' };
        yield { type: 'block-end', index, block: { type: 'image', attachment: ref } };
        index += 1;
      } else {
        const reason = !attachments ? 'no attachment service' : 'exceeds maxImageBytes';
        const notice = `[gemini image generated: ${bytes.length} bytes, mime=${inline.mimeType || 'image/png'} (not attached: ${reason})]`;
        yield { type: 'block-start', index, blockType: 'text' };
        yield { type: 'text-delta', index, text: notice };
        yield { type: 'block-end', index, block: { type: 'text', text: notice } };
        index += 1;
      }
    }
  }

  const usage = response?.usageMetadata;
  if (usage) {
    const cacheReadTokens = usage.cachedContentTokenCount || 0;
    const promptTotal = usage.promptTokenCount || 0;
    const inputTokens = Math.max(0, promptTotal - cacheReadTokens);
    const outputTokens = (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0);
    yield {
      type: 'usage',
      usage: {
        inputTokens,
        outputTokens,
        ...(typeof usage.totalTokenCount === 'number' ? { totalTokens: usage.totalTokenCount } : {}),
        ...(cacheReadTokens > 0 ? { cacheReadTokens } : {})
      }
    };
  }
  yield { type: 'finish', reason: { kind: 'stop' } };
}

/** Check whether a model ID is enabled in the native image generation allowlist. */
function isImageModel(providerId, modelId, cfg) {
  const id = String(modelId);
  const list = Array.isArray(imageModelsCache) ? imageModelsCache : [];
  if (list.includes(id)) return true;
  if (cfg && Array.isArray(cfg.models)) return cfg.models.includes(id);
  const legacy = cfg && cfg.models && typeof cfg.models === 'object' && Array.isArray(cfg.models[providerId])
    ? cfg.models[providerId] : [];
  return legacy.includes(id);
}

/** Normalize a Gemini base URL by trimming whitespace and trailing slashes. */
function normalizeGeminiBaseUrl(url) {
  if (!url) return DEFAULT_BASE_URL;
  return String(url).trim().replace(/\/+$/, '');
}

/**
 * Ensure a Gemini / Vertex REST base URL includes a version segment without duplicating it.
 * Preserves URLs that already contain a version path (e.g. `/v1beta`, `/v1`,
 * `/v1/publishers/google`, `/v1beta1/publishers/google`, or `/publishers/...`).
 */
function geminiVersionedBaseUrl(url) {
  const clean = normalizeGeminiBaseUrl(url);
  if (/\/(?:v1beta1|v1beta|v1alpha|v1)(?:\/|$)/i.test(clean) || /\/publishers\/[^/]+$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1beta`;
}

/** Query a Gemini endpoint's `/models` catalog and filter for `generateContent`-capable models. */
async function fetchGeminiModels(baseURL, apiKey, signal, proxyURL) {
  const fetchUrl = `${geminiVersionedBaseUrl(baseURL)}/models?key=${encodeURIComponent(apiKey || '')}`;

  const headers = {
    'Accept': 'application/json',
    'x-goog-api-key': apiKey || '',
    'Authorization': `Bearer ${apiKey || ''}`
  };

  const dispatcher = await getProxyDispatcher(proxyURL);
  const res = await runWithProxy(proxyURL, () => fetch(fetchUrl, {
    method: 'GET',
    headers,
    signal,
    ...(dispatcher ? { dispatcher } : {})
  }), fetchUrl);

  if (!res.ok) {
    const errorText = await res.text().catch(() => '');
    const isVertexExpress = /aiplatform\.googleapis\.com/i.test(baseURL) && (res.status === 401 || res.status === 404);
    const detail = isVertexExpress
      ? 'Vertex AI Express endpoints do not support API-key /models discovery; please add model IDs manually (e.g. gemini-2.5-flash, gemini-3-flash-preview).'
      : (errorText.slice(0, 200) || res.statusText);
    const err = new Error(`HTTP ${res.status}: ${detail}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  if (!data || !Array.isArray(data.models)) {
    throw new Error('dsh-gemini-custom: endpoint response did not include a valid models array');
  }

  return data.models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => {
      const cleanId = m.name.replace(/^models\//, '');
      return {
        id: cleanId,
        name: m.displayName || cleanId,
        contextWindow: m.inputTokenLimit || DEFAULT_CONTEXT_WINDOW,
        maxTokens: m.outputTokenLimit || DEFAULT_MAX_TOKENS,
        inputModalities: ['text', 'image']
      };
    });
}

/** Resolve an API key for a provider from saved providers, credentials service, or environment variables. */
async function resolveSavedApiKey(ctx, providerId, mergedProviders) {
  const entry = providerId ? (mergedProviders || {})[providerId] : undefined;
  if (entry && typeof entry.apiKey === 'string' && entry.apiKey.trim()) {
    return entry.apiKey.trim();
  }
  const envRef = providerId ? envNameFor(providerId) : undefined;
  try {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined;
    if (credentials && typeof credentials.resolve === 'function') {
      for (const ref of [envRef, providerId]) {
        if (!ref) continue;
        try {
          const hit = await credentials.resolve(ref);
          if (hit && typeof hit.value === 'string' && hit.value.trim()) return hit.value.trim();
        } catch (e) { /* try next */ }
      }
    }
  } catch (e) { /* credentials service unavailable */ }
  if (envRef && typeof process.env[envRef] === 'string' && process.env[envRef].trim()) {
    return process.env[envRef].trim();
  }
  return undefined;
}

export async function apply(ctx, config) {
  const logger = ctx.logger ? ctx.logger('dsh-gemini-custom') : console;
  const defaultProxyUrl = normalizeProxyUrl(config.proxyURL);

  ctx.__geminiProviders = config.providers || {};
  ctx.__geminiAudioCfg = config.audioTool || {};
  ctx.__geminiImageCfg = config.imageGeneration || {};
  ctx.__geminiProxyUrl = defaultProxyUrl;

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => closeAllProxyDispatchers(), 'dsh-gemini-custom: proxy dispatchers');
  }

  try { imageModelsCache = await loadImageModels(); } catch (e) { imageModelsCache = []; }
  try { providersCache = await loadProviders(); } catch (e) { providersCache = {}; }

  // Pre-load undici if any provider, audio tool, or default config specifies a proxy.
  const hasAnyProxy = Boolean(
    defaultProxyUrl
    || normalizeProxyUrl(config.audioTool?.proxyURL)
    || Object.values(config.providers || {}).some((p) => p && normalizeProxyUrl(p.proxyURL))
    || Object.values(providersCache || {}).some((p) => p && normalizeProxyUrl(p.proxyURL))
  );
  if (hasAnyProxy) {
    await loadUndici();
    ensureProxyFetchHook();
  }

  // 1. Hydrate static config providers (auto-discover models when omitted and an API key is provided).
  const staticProviders = {};
  for (const [providerId, providerConfig] of Object.entries(config.providers || {})) {
    if (!providerConfig || !providerConfig.baseURL) continue;
    const providerProxy = normalizeProxyUrl(providerConfig.proxyURL) || defaultProxyUrl;
    let activeModels = Array.isArray(providerConfig.models) && providerConfig.models.length > 0
      ? [...providerConfig.models] : [];
    if (activeModels.length === 0 && providerConfig.apiKey) {
      try {
        activeModels = await fetchGeminiModels(providerConfig.baseURL, providerConfig.apiKey, undefined, providerProxy);
        logger.info(`auto-discovered ${activeModels.length} Gemini model(s) for provider "${providerId}"`);
      } catch (e) {
        logger.warn(`failed to auto-discover Gemini models for provider "${providerId}":`, e?.message || e);
      }
    }
    if (activeModels.length === 0) {
      activeModels = [
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS },
        { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', contextWindow: DEFAULT_CONTEXT_WINDOW, maxTokens: DEFAULT_MAX_TOKENS }
      ];
    }
    staticProviders[providerId] = {
      ...providerConfig,
      baseURL: normalizeGeminiBaseUrl(providerConfig.baseURL),
      proxyURL: normalizeProxyUrl(providerConfig.proxyURL),
      models: activeModels
    };
  }
  ctx.__geminiProviders = staticProviders;

  // 2. Register standalone GeminiCustomAdapter directly on ctx.llm (completely isolated from llm-pi-ai).
  let syncAdapterRegistration = () => ({ registered: [], skipped: [] });
  let ownedRoutes = new Set();

  try {
    const dshLlm = await import('@deepseek-ai/dsh-llm');
    const piAiPkg = await import('@deepseek-ai/dsh-llm-pi-ai');
    const { googleGenerativeAIApi } = await import('@earendil-works/pi-ai/api/google-generative-ai.lazy');

    const {
      LlmError,
      assertUsableApiKey,
      attributionHeaders,
      resolveImageAttachmentAccess,
      resolveRetryPolicy
    } = dshLlm;
    const { PiAiAdapter } = piAiPkg;

    const buildProfilesMap = (rawProviders) => {
      const map = new Map();
      const api = googleGenerativeAIApi();
      for (const [providerId, p] of Object.entries(rawProviders || {})) {
        if (!p || typeof p.baseURL !== 'string' || !p.baseURL.trim()) continue;
        const displayName = (typeof p.displayName === 'string' && p.displayName.trim()) ? p.displayName.trim() : providerId;
        const versionedBaseUrl = geminiVersionedBaseUrl(p.baseURL);
        const rawModels = Array.isArray(p.models) ? p.models : [];
        const modelCapsById = new Map();
        const builtModels = rawModels
          .filter((m) => m && typeof m.id === 'string' && m.id.trim())
          .map((m) => {
            const id = m.id.trim();
            const safeInput = Array.isArray(m.input)
              ? m.input.filter((x) => x === 'text' || x === 'image')
              : [];
            modelCapsById.set(id, {
              audioInput: m.audioInput !== false,
              multimodalFunctionResponse: typeof m.multimodalFunctionResponse === 'boolean'
                ? m.multimodalFunctionResponse : undefined
            });
            return {
              id,
              name: (typeof m.name === 'string' && m.name.trim()) ? m.name.trim() : id,
              api: 'google-generative-ai',
              provider: providerId,
              baseUrl: versionedBaseUrl,
              input: safeInput.length > 0 ? safeInput : ['text', 'image'],
              contextWindow: Number(m.contextWindow) > 0 ? Math.floor(Number(m.contextWindow)) : DEFAULT_CONTEXT_WINDOW,
              maxTokens: Number(m.maxTokens) > 0 ? Math.floor(Number(m.maxTokens)) : DEFAULT_MAX_TOKENS,
              reasoning: false,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
            };
          });

        const effectiveProxyUrl = normalizeProxyUrl(p.proxyURL) || defaultProxyUrl;
        if (effectiveProxyUrl && isValidProxyUrl(effectiveProxyUrl)) {
          getProxyDispatcherSync(effectiveProxyUrl);
        }

        const wrapStreamOptions = (options) => {
          const prevOnPayload = options && typeof options.onPayload === 'function' ? options.onPayload : undefined;
          return {
            ...(options || {}),
            onPayload: async (params, model) => {
              const baseParams = prevOnPayload ? ((await prevOnPayload(params, model)) ?? params) : params;
              const liveAudioCfg = ctx.__geminiAudioCfg || {};
              const modelId = model?.id || params?.model;
              const caps = modelId ? modelCapsById.get(modelId) : undefined;
              const audioAllowed = liveAudioCfg.inlineContextAudio !== false && (!caps || caps.audioInput !== false);
              return enhanceGeminiPayload(baseParams, model, {
                inlineContextAudio: audioAllowed,
                multimodalFunctionResponse: caps?.multimodalFunctionResponse,
                maxBytes: liveAudioCfg.maxBytes,
                maxTotalBytes: liveAudioCfg.maxTotalAudioBytes,
                allowedRoots: liveAudioCfg.allowedRoots,
                sessionCwd: resolveSessionCwd(ctx, options && options.sessionId),
                logger
              });
            }
          };
        };

        const piProvider = {
          id: providerId,
          name: displayName,
          baseUrl: versionedBaseUrl,
          auth: {
            apiKey: {
              name: displayName,
              resolve: ({ credential }) => Promise.resolve({
                auth: credential?.key === undefined ? {} : { apiKey: credential.key },
                source: displayName
              })
            }
          },
          getModels: () => builtModels,
          stream: (model, context, options) => runWithProxySync(effectiveProxyUrl, () => api.stream(model, context, wrapStreamOptions(options)), versionedBaseUrl),
          streamSimple: (model, context, options) => runWithProxySync(effectiveProxyUrl, () => api.streamSimple(model, context, wrapStreamOptions(options)), versionedBaseUrl)
        };

        const retryPolicy = resolveRetryPolicy(
          toDshRetryPolicyConfig(p.retryPolicy),
          `dsh-gemini-custom: provider "${providerId}" retryPolicy`
        );

        map.set(providerId, {
          provider: providerId,
          displayName,
          api: 'google-generative-ai',
          baseURL: versionedBaseUrl,
          streamIdleTimeoutMs: 300_000,
          maxRequestImageBytes: DEFAULT_MAX_BYTES,
          maxRequestImages: 50,
          imageOffloadCountQuantum: 10,
          requestImagePixelBudget: 2048 * 2048,
          requestImageMaxBytes: 1024 * 1024,
          retryPolicy,
          piProvider,
          modelErrors: new Map(),
          configuredMaxTokens: new Map(),
          __rawBaseURL: normalizeGeminiBaseUrl(p.baseURL),
          __proxyURL: effectiveProxyUrl,
          __rawRetryPolicy: normalizeRetry(p.retryPolicy),
          __apiKey: typeof p.apiKey === 'string' && p.apiKey.trim() ? p.apiKey.trim() : undefined,
          __modelsById: new Map(builtModels.map((m) => [m.id, m]))
        });
      }
      return map;
    };

    let currentProfiles = buildProfilesMap(getMergedProviders(staticProviders));

    const resolveApiKey = async (providerId, profile) => {
      if (profile?.__proxyURL && isValidProxyUrl(profile.__proxyURL)) {
        await getProxyDispatcher(profile.__proxyURL).catch((e) => {
          logger.warn(`failed to prepare proxy dispatcher for "${providerId}":`, e?.message || e);
        });
      }
      const merged = getMergedProviders(staticProviders);
      const raw = profile?.__apiKey || await resolveSavedApiKey(ctx, providerId, merged);
      if (raw && raw.length > 0) {
        return typeof assertUsableApiKey === 'function'
          ? assertUsableApiKey(raw, 'dsh-gemini-custom', `gemini-providers.json (${providerId})`)
          : raw;
      }
      throw new LlmError(
        `dsh-gemini-custom: no API key configured for provider "${providerId}"; configure it in Settings -> Gemini`,
        'MISSING_CREDENTIAL'
      );
    };

    const resolveProviderConn = async (providerId) => {
      await loadProviders();
      const profile = currentProfiles.get(providerId);
      const merged = getMergedProviders(staticProviders);
      const entry = merged[providerId] || {};
      const apiKey = await resolveApiKey(providerId, profile).catch(() => undefined)
        || entry.apiKey
        || resolveAudioEndpoint(ctx.__geminiAudioCfg || {}, merged, defaultProxyUrl).apiKey;
      const baseURL = profile?.__rawBaseURL || entry.baseURL || DEFAULT_BASE_URL;
      const proxyURL = profile?.__proxyURL || normalizeProxyUrl(entry.proxyURL) || defaultProxyUrl;
      return {
        apiKey,
        baseURL,
        proxyURL,
        retryPolicy: profile?.__rawRetryPolicy || entry.retryPolicy
      };
    };

    const auth = {
      credentials: {
        read: async () => undefined,
        list: async () => [],
        modify: async () => undefined,
        delete: async () => {}
      },
      authContext: {
        env: async (envKey) => process.env[envKey],
        fileExists: async () => false
      }
    };

    class GeminiCustomAdapter extends PiAiAdapter {
      resolveModel(provider, model, signal) {
        const liveCfg = ctx.__geminiImageCfg || {};
        if (isImageModel(provider, model, liveCfg)) {
          const profile = currentProfiles.get(provider);
          const hit = profile?.__modelsById?.get(model);
          return Promise.resolve({
            provider,
            id: model,
            name: hit?.name || model,
            inputModalities: ['text', 'image'],
            context: { contextWindow: hit?.contextWindow || DEFAULT_CONTEXT_WINDOW }
          });
        }
        return super.resolveModel(provider, model, signal);
      }

      async prepareCall(provider, model, signal) {
        const liveCfg = ctx.__geminiImageCfg || {};
        if (isImageModel(provider, model, liveCfg)) {
          const modelInfo = await this.resolveModel(provider, model, signal);
          return {
            model: modelInfo,
            stream: (options) => geminiImageStream(
              resolveProviderConn, ctx, liveCfg, provider, model, options, attributionHeaders, LlmError
            )
          };
        }
        return super.prepareCall(provider, model, signal);
      }

      stream(options) {
        const liveCfg = ctx.__geminiImageCfg || {};
        if (isImageModel(options.provider, options.model, liveCfg)) {
          return geminiImageStream(
            resolveProviderConn, ctx, liveCfg, options.provider, options.model, options, attributionHeaders, LlmError
          );
        }
        return super.stream(options);
      }
    }

    const adapter = new GeminiCustomAdapter({
      profiles: () => currentProfiles,
      resolveApiKey,
      auth,
      resolveAttachments: () => (typeof ctx.get === 'function' ? ctx.get('attachments') : undefined),
      resolveImageAccess: typeof resolveImageAttachmentAccess === 'function'
        ? (attachments, ref) => resolveImageAttachmentAccess(
          attachments,
          (hostPath) => ctx.get?.('fs')?.processPathFromHostPath?.(hostPath),
          ref
        )
        : undefined
    });

    let registration;
    let lastSyncedSignature = '';

    /**
     * Atomically sync this plugin's provider routes to `ctx.llm`.
     * When `strictForId` is set and already owned by another adapter, throws `DUPLICATE_ADAPTER`
     * without mutating current routes; other pre-existing external conflicts are skipped with a warning.
     */
    syncAdapterRegistration = (nextRawProviders, { strictForId, updatedProviderId, force = false } = {}) => {
      const merged = nextRawProviders ?? getMergedProviders(staticProviders);
      const signature = JSON.stringify(merged);
      if (!force && signature === lastSyncedSignature) {
        return { registered: [...ownedRoutes], skipped: [] };
      }

      const prevProfiles = currentProfiles;
      const nextProfiles = buildProfilesMap(merged);
      const existingExternal = new Set(
        typeof ctx.llm?.listProviders === 'function'
          ? ctx.llm.listProviders()
            .map((p) => p && p.id)
            .filter((id) => id && !ownedRoutes.has(id))
          : []
      );

      if (strictForId && existingExternal.has(strictForId)) {
        throw new LlmError(
          `dsh-gemini-custom: provider "${strictForId}" is already registered by another adapter`,
          'DUPLICATE_ADAPTER'
        );
      }

      const skipped = [];
      const candidateRoutes = [...nextProfiles.keys()].filter((id) => {
        if (existingExternal.has(id)) {
          skipped.push(id);
          logger.warn(
            `provider "${id}" is already registered by another adapter (e.g. an existing entry on the Models page); skipping in dsh-gemini-custom`
          );
          return false;
        }
        return true;
      });

      currentProfiles = nextProfiles;
      try {
        if (typeof ctx.llm?.registerAdapter === 'function') {
          if (registration === undefined) {
            if (candidateRoutes.length > 0) {
              registration = ctx.llm.registerAdapter(candidateRoutes, adapter);
            }
          } else {
            registration.replace(candidateRoutes);
          }
        }
      } catch (err) {
        currentProfiles = prevProfiles;
        throw err;
      }

      ownedRoutes = new Set(candidateRoutes);
      lastSyncedSignature = signature;

      if (typeof ctx.emit === 'function') {
        if (updatedProviderId && ownedRoutes.has(updatedProviderId)) {
          ctx.emit('llm/models-updated', updatedProviderId);
        } else {
          for (const id of ownedRoutes) ctx.emit('llm/models-updated', id);
        }
      }
      return { registered: candidateRoutes, skipped };
    };

    const initResult = syncAdapterRegistration(getMergedProviders(staticProviders), { force: true });
    logger.info(
      `registered standalone Gemini adapter on ctx.llm (${initResult.registered.length} provider(s): ${initResult.registered.join(', ') || 'none'})`
    );
  } catch (err) {
    logger.error('failed to initialize standalone Gemini adapter:', err);
  }

  // 3. Register the `gemini_audio` tool for direct local audio input to Gemini `generateContent`.
  const audioCfg = config.audioTool || {};
  if (audioCfg.enabled !== false && ctx.tools && typeof ctx.tools.register === 'function') {
    let defineTool;
    try {
      ({ defineTool } = await import('@deepseek-ai/dsh-tools'));
    } catch (err) {
      logger.warn('gemini_audio: failed to load @deepseek-ai/dsh-tools; tool not registered:', err?.message || err);
    }
    if (defineTool) {
      const timeoutMs = Number.isFinite(audioCfg.timeoutMs) && audioCfg.timeoutMs > 0
        ? audioCfg.timeoutMs : DEFAULT_AUDIO_TIMEOUT_MS;
      const maxBytes = Number.isFinite(audioCfg.maxBytes) && audioCfg.maxBytes > 0
        ? audioCfg.maxBytes : DEFAULT_MAX_BYTES;
      const allowedRoots = Array.isArray(audioCfg.allowedRoots) ? audioCfg.allowedRoots : [];

      const resolveToolCwd = (exec) => {
        if (exec && typeof exec.cwd === 'string' && exec.cwd.trim()) return exec.cwd;
        try {
          const projCwd = exec?.agent?.session?.projection?.('workingDirectory');
          if (typeof projCwd === 'string' && projCwd.trim()) return projCwd;
        } catch (e) { /* ignore */ }
        const headerCwd = exec?.agent?.session?.header?.cwd;
        if (typeof headerCwd === 'string' && headerCwd.trim()) return headerCwd;
        const wdSvc = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
        if (typeof wdSvc?.defaultDirectory === 'string' && wdSvc.defaultDirectory.trim()) return wdSvc.defaultDirectory;
        return process.cwd();
      };

      ctx.tools.register(defineTool({
        name: 'gemini_audio',
        description: '将本地音频文件（wav / mp3 / m4a / aiff / aac / ogg / flac / amr）挂载到当前对话上下文中，供当前 Gemini 模型直接听取原声并结合上下文作答（无需传 prompt，也无需重复调用）。若用户已通过附件上传或 @路径 引用音频，主模型已能直接听取，不必再调用本工具；若当前会话使用的是非 Gemini 路由，则自动回退为独立音频理解请求。',
        parameters: {
          filePath: {
            type: 'string',
            required: true,
            description: '本地音频文件路径（绝对路径或相对于当前工作目录的路径）。'
          },
          prompt: {
            type: 'string',
            description: '可选；仅在非 Gemini 路由回退为独立音频理解时使用，Gemini 路由下直接挂载原声进主上下文，无需填写。'
          },
          model: {
            type: 'string',
            description: '可选；仅在独立回退模式下覆盖默认使用的 Gemini 模型 ID。'
          }
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', required: true },
              mode: { type: 'string' },
              model: { type: 'string' },
              fileName: { type: 'string' },
              mimeType: { type: 'string' },
              bytes: { type: 'number' },
              audioTokens: { type: 'number' },
              totalTokens: { type: 'number' }
            }
          },
          render: (_args, value) => [{ type: 'text', text: formatAudioOutput(value) }]
        },
        timeoutMs,
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          const rawFilePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
          if (!rawFilePath) throw new Error('gemini_audio: filePath is required.');
          const filePath = resolve(resolveToolCwd(exec), rawFilePath);
          if (!isPathAllowed(filePath, allowedRoots)) {
            throw new Error(`gemini_audio: path is outside allowedRoots: ${filePath}`);
          }

          const ext = extname(filePath).toLowerCase();
          const mimeType = AUDIO_MIME_TYPES[ext];
          if (!mimeType) {
            throw new Error(`gemini_audio: unsupported audio extension "${ext}". Supported: ${Object.keys(AUDIO_MIME_TYPES).join(', ')}`);
          }

          const info = await stat(filePath);
          if (!info.isFile()) throw new Error(`gemini_audio: not a regular file: ${filePath}`);

          const audioRes = await readAudioInlineDataResult(filePath, { maxBytes, allowedRoots, logger });
          if (audioRes.status === 'skipped') {
            throw new Error(`gemini_audio: ${audioRes.detail}`);
          }
          if (audioRes.status !== 'ok') {
            throw new Error(`gemini_audio: failed to load audio file: ${filePath}`);
          }
          const audio = audioRes.audio;

          const configuredMode = audioCfg.mode || 'auto';
          const activeRoute = (() => {
            try { return exec?.agent?.model?.current?.(); } catch (e) { return undefined; }
          })();
          const activeProvider = activeRoute?.provider;
          const activeModelId = activeRoute?.model;
          const activeModelSupportsAudio = (() => {
            if (!activeProvider || !ownedRoutes.has(activeProvider)) return false;
            const merged = getMergedProviders(staticProviders);
            const prov = merged[activeProvider];
            const found = Array.isArray(prov?.models) ? prov.models.find((m) => m && m.id === activeModelId) : undefined;
            return found ? found.audioInput !== false : true;
          })();
          const hasExplicitPrompt = typeof args.prompt === 'string' && args.prompt.trim().length > 0;
          const useContextMount = configuredMode === 'context'
            || (configuredMode === 'auto' && audioCfg.inlineContextAudio !== false && (
              activeModelSupportsAudio
              || (!exec?.agent && !hasExplicitPrompt)
            ));

          if (useContextMount) {
            const fileName = basename(filePath);
            const mountMarker = `[${AUDIO_MOUNT_TAG} path=${JSON.stringify(filePath)} mime=${JSON.stringify(audio.mimeType)} bytes=${audio.size}]`;
            const sizeDesc = audio.transcoded && audio.originalSize
              ? `${audio.mimeType}，${formatByteSize(audio.size)}，由 ${formatByteSize(audio.originalSize)} 自动压缩`
              : `${audio.mimeType}，${formatByteSize(audio.size)}`;
            return {
              text: `${mountMarker}\n已将本地音频 "${fileName}"（${sizeDesc}）原声挂载到当前对话上下文。请直接结合音频原声与对话上下文回复用户，无需再次调用 gemini_audio。`,
              mode: 'context',
              fileName,
              mimeType: audio.mimeType,
              bytes: audio.size
            };
          }

          const data = audio.data;
          const effectiveMimeType = audio.mimeType;
          await loadProviders();
          const endpoint = resolveAudioEndpoint(audioCfg, getMergedProviders(staticProviders), defaultProxyUrl);
          if (!endpoint.apiKey) {
            throw new Error('gemini_audio: no API key configured (set audioTool.apiKey or configure a provider in Settings -> Gemini).');
          }

          const model = typeof args.model === 'string' && args.model
            ? args.model : (audioCfg.model || DEFAULT_AUDIO_MODEL);
          const prompt = hasExplicitPrompt
            ? args.prompt : (audioCfg.prompt || DEFAULT_AUDIO_PROMPT);

          const url = `${geminiVersionedBaseUrl(endpoint.baseURL)}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(endpoint.apiKey)}`;
          const body = {
            contents: [{
              role: 'user',
              parts: [
                { inlineData: { mimeType: effectiveMimeType, data } },
                { text: prompt }
              ]
            }]
          };

          const dispatcher = await getProxyDispatcher(endpoint.proxyURL);
          const res = await runWithProxy(endpoint.proxyURL, () => fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': endpoint.apiKey
            },
            body: JSON.stringify(body),
            signal: exec?.signal,
            ...(dispatcher ? { dispatcher } : {})
          }), url);

          if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(`gemini_audio: upstream returned HTTP ${res.status}: ${detail.slice(0, 300)}`);
          }

          const payload = await res.json();
          const parsed = parseAudioResponse(payload);
          if (!parsed.text) {
            throw new Error('gemini_audio: Gemini response contained no text content.');
          }
          return {
            text: parsed.text,
            mode: 'standalone',
            model,
            fileName: basename(filePath),
            mimeType: effectiveMimeType,
            bytes: audio.size,
            ...(parsed.audioTokens !== undefined ? { audioTokens: parsed.audioTokens } : {}),
            ...(parsed.totalTokens !== undefined ? { totalTokens: parsed.totalTokens } : {})
          };
        }
      }));
      logger.info('registered gemini_audio tool');
    }
  }

  // 4. Register HTTP API bridge for the dedicated web Settings -> Gemini panel.
  try {
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
    if (webServer && typeof webServer.register === 'function') {
      const sendJson = (res, statusCode, payload) => {
        const body = JSON.stringify(payload);
        res.statusCode = statusCode;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(body);
      };
      const sendError = (res, statusCode, code, error, extra) => {
        sendJson(res, statusCode, { ok: false, code, error, ...(extra || {}) });
      };
      const readBody = (req) => new Promise((resolveBody) => {
        let data = '';
        let oversized = false;
        req.on('data', (chunk) => {
          data += chunk;
          if (data.length > 1e6) {
            oversized = true;
            req.destroy();
            resolveBody(undefined);
          }
        });
        req.on('end', () => {
          if (oversized) return;
          try { resolveBody(JSON.parse(data || '{}')); } catch (e) { resolveBody(undefined); }
        });
        req.on('error', () => resolveBody(undefined));
      });
      const mountRoute = (path, handler) => {
        const dispose = webServer.register({ kind: 'exact', path, handler });
        if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(() => dispose);
        }
        logger.info(`registered HTTP route ${path}`);
      };

      mountRoute('/api/dsh-gemini-custom/image-models', async (req, res) => {
        try {
          if (req.method === 'GET' || req.method === 'HEAD') {
            const models = await loadImageModels();
            sendJson(res, 200, { ok: true, models });
            return;
          }
          if (req.method !== 'POST') {
            sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
            return;
          }
          const body = await readBody(req);
          if (!body || typeof body !== 'object') {
            sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
            return;
          }
          const list = Array.isArray(body.models) ? body.models.filter((m) => typeof m === 'string') : [];
          await saveImageModels(list);
          logger.info(`updated image-models allowlist (${list.length} model(s))`);
          sendJson(res, 200, { ok: true, models: list });
        } catch (e) {
          logger.error('image-models route failed:', e);
          sendError(res, 500, 'INTERNAL_ERROR', String((e && e.message) || e));
        }
      });

      mountRoute('/api/dsh-gemini-custom/discover', async (req, res) => {
        if (req.method !== 'POST') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
          return;
        }
        const body = await readBody(req);
        if (!body || typeof body !== 'object') {
          sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
          return;
        }
        if (typeof body.baseURL !== 'string' || !body.baseURL.trim()) {
          sendError(res, 400, 'MISSING_BASE_URL', 'Base URL is required.');
          return;
        }
        if (!isValidHttpUrl(body.baseURL)) {
          sendError(res, 400, 'INVALID_BASE_URL', 'Base URL must be a valid HTTP or HTTPS URL.');
          return;
        }
        const rawProxy = body.proxyURL !== undefined ? normalizeProxyUrl(body.proxyURL) : undefined;
        if (rawProxy && !isValidProxyUrl(rawProxy)) {
          sendError(res, 400, 'INVALID_PROXY_URL', 'Proxy URL must be a valid HTTP, HTTPS, or SOCKS5 URL.');
          return;
        }
        try {
          await loadProviders();
          const merged = getMergedProviders(staticProviders);
          const stored = body.provider ? merged[body.provider] : undefined;
          const proxyURL = rawProxy !== undefined
            ? (rawProxy || defaultProxyUrl)
            : (normalizeProxyUrl(stored && stored.proxyURL) || defaultProxyUrl);
          let apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : undefined;
          if (!apiKey) {
            apiKey = await resolveSavedApiKey(ctx, body.provider, merged);
          }
          if (!apiKey) {
            for (const envName of ['GOOGLE_API_KEY', 'GEMINI_API_KEY']) {
              if (process.env[envName] && String(process.env[envName]).trim()) {
                apiKey = String(process.env[envName]).trim();
                break;
              }
            }
          }
          if (!apiKey) {
            sendError(res, 400, 'MISSING_API_KEY', 'API key is required to discover models.');
            return;
          }
          const policy = body.retryPolicy !== undefined ? body.retryPolicy : (stored && stored.retryPolicy);
          const models = await withRetry(policy, () => fetchGeminiModels(body.baseURL, apiKey, undefined, proxyURL));
          sendJson(res, 200, { ok: true, models });
        } catch (e) {
          const detail = String((e && e.message) || e);
          logger.error(`discover failed for ${body.baseURL}:`, e);
          sendError(res, 502, 'DISCOVER_FAILED', detail, { detail });
        }
      });

      mountRoute('/api/dsh-gemini-custom/schema', async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
          return;
        }
        try {
          sendJson(res, 200, { ok: true, schema: Config.toJSON() });
        } catch (e) {
          sendError(res, 500, 'INTERNAL_ERROR', String((e && e.message) || e));
        }
      });

      mountRoute('/api/dsh-gemini-custom/providers', async (req, res) => {
        try {
          if (req.method === 'GET' || req.method === 'HEAD') {
            providersCache = null;
            const providers = await loadProviders();
            try { syncAdapterRegistration(getMergedProviders(staticProviders)); } catch (e) { /* ignore */ }
            const safe = {};
            for (const [id, p] of Object.entries(providers)) {
              safe[id] = {
                displayName: p.displayName || id,
                baseURL: p.baseURL || '',
                proxyURL: normalizeProxyUrl(p.proxyURL),
                hasKey: !!(p.apiKey && String(p.apiKey).trim()),
                registered: ownedRoutes.has(id),
                models: Array.isArray(p.models) ? p.models : [],
                retryPolicy: normalizeRetry(p.retryPolicy)
              };
            }
            sendJson(res, 200, {
              ok: true,
              providers: safe,
              imageModels: await loadImageModels(),
              defaultProxyURL: defaultProxyUrl
            });
            return;
          }
          if (req.method !== 'POST') {
            sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
            return;
          }
          const body = await readBody(req);
          if (!body || typeof body !== 'object') {
            sendError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
            return;
          }
          const providers = { ...(await loadProviders()) };

          if (body.action === 'delete') {
            const id = typeof body.id === 'string' ? body.id.trim() : '';
            if (!id) {
              sendError(res, 400, 'MISSING_PROVIDER_ID', 'Provider ID is required.');
              return;
            }
            delete providers[id];
            await saveProviders(providers);
            syncAdapterRegistration(getMergedProviders(staticProviders), { force: true });
            logger.info(`deleted provider "${id}"`);
            sendJson(res, 200, { ok: true });
            return;
          }

          const id = typeof body.id === 'string' ? body.id.trim() : '';
          if (!id) {
            sendError(res, 400, 'MISSING_PROVIDER_ID', 'Provider ID is required.');
            return;
          }
          if (!PROVIDER_ID_PATTERN.test(id)) {
            sendError(res, 400, 'INVALID_PROVIDER_ID', 'Provider ID may contain only letters, digits, underscores, and hyphens.');
            return;
          }
          const baseURL = typeof body.baseURL === 'string' ? body.baseURL.trim() : '';
          if (!baseURL) {
            sendError(res, 400, 'MISSING_BASE_URL', 'Base URL is required.');
            return;
          }
          if (!isValidHttpUrl(baseURL)) {
            sendError(res, 400, 'INVALID_BASE_URL', 'Base URL must be a valid HTTP or HTTPS URL.');
            return;
          }
          const prev = providers[id] || {};
          const proxyURL = body.proxyURL !== undefined
            ? normalizeProxyUrl(body.proxyURL)
            : normalizeProxyUrl(prev.proxyURL);
          if (proxyURL && !isValidProxyUrl(proxyURL)) {
            sendError(res, 400, 'INVALID_PROXY_URL', 'Proxy URL must be a valid HTTP, HTTPS, or SOCKS5 URL.');
            return;
          }
          const effectiveProxy = proxyURL || defaultProxyUrl;
          if (effectiveProxy) {
            await getProxyDispatcher(effectiveProxy);
          }
          const modelsIn = Array.isArray(body.models) ? body.models : (prev.models || []);
          const models = modelsIn
            .map((m) => {
              if (typeof m === 'string') {
                const trimmed = m.trim();
                return trimmed ? { id: trimmed, name: trimmed } : null;
              }
              if (!m || typeof m.id !== 'string' || !m.id.trim()) return null;
              const entry = {
                id: m.id.trim(),
                name: String(m.name || m.id).trim()
              };
              const cw = Number(m.contextWindow);
              if (Number.isFinite(cw) && cw > 0) entry.contextWindow = Math.floor(cw);
              const mt = Number(m.maxTokens);
              if (Number.isFinite(mt) && mt > 0) entry.maxTokens = Math.floor(mt);
              if (Array.isArray(m.input) && m.input.length > 0) {
                const filteredInput = m.input.filter((x) => x === 'text' || x === 'image');
                if (filteredInput.length > 0) entry.input = filteredInput;
              }
              if (typeof m.audioInput === 'boolean') {
                entry.audioInput = m.audioInput;
              }
              if (typeof m.multimodalFunctionResponse === 'boolean') {
                entry.multimodalFunctionResponse = m.multimodalFunctionResponse;
              }
              return entry;
            })
            .filter(Boolean);
          const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : prev.apiKey;
          providers[id] = {
            displayName: typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim() : (prev.displayName || id),
            baseURL: normalizeGeminiBaseUrl(baseURL),
            ...(proxyURL ? { proxyURL } : {}),
            apiKey,
            models,
            retryPolicy: normalizeRetry(body.retryPolicy !== undefined ? body.retryPolicy : prev.retryPolicy)
          };

          const candidateMerged = { ...staticProviders, ...providers };
          try {
            syncAdapterRegistration(candidateMerged, { strictForId: id, updatedProviderId: id, force: true });
          } catch (regErr) {
            if (regErr && regErr.code === 'DUPLICATE_ADAPTER') {
              sendError(
                res,
                409,
                'DUPLICATE_ADAPTER',
                `Provider ID "${id}" is already registered by another adapter.`,
                { provider: id }
              );
              return;
            }
            throw regErr;
          }

          await saveProviders(providers);
          logger.info(`saved provider "${id}" (${models.length} model(s), key=${apiKey ? 'set' : 'none'})`);
          sendJson(res, 200, { ok: true });
        } catch (e) {
          logger.error('providers route failed:', e);
          sendError(res, 500, 'INTERNAL_ERROR', String((e && e.message) || e));
        }
      });
    }
  } catch (e) {
    logger.warn('failed to register webServer routes:', (e && e.message) || e);
  }
}
