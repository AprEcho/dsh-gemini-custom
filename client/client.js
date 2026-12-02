window.__ModuleLoader__.load({
  id: 'dsh-gemini-custom',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')
    var jsx = require('react/jsx-runtime')
    var P = require('@deepseek-ai/dsh-client-ui-primitives')

    var Button = P.Button
    var Checkbox = P.Checkbox
    var Modal = P.Modal
    var IconPlus = P.IconPlusOutlineRegular
    var IconChevron = P.IconChevronDownOutlineRegular
    var IconChevronRight = P.IconChevronRightOutlineRegular
    var IconDrag = P.IconDragHandleOutlineRegular
    var IconTrash = P.IconTrashOutlineRegular

    var LOCALE_NS = 'settings.gemini-custom'
    var API_PREFIX = 'api/dsh-gemini-custom/'
    var PROVIDER_ID_RE = /^[a-zA-Z0-9_-]+$/
    var PROXY_PROTOCOLS = { 'http:': true, 'https:': true, 'socks:': true, 'socks5:': true, 'socks5h:': true }

    /** English copy dictionary (source of truth for key parity). */
    var EN = {
      nav: 'Gemini',
      title: 'Gemini',
      intro: 'Manage custom native Gemini API providers, models, proxy routing, and image generation independently. Routes register directly into the model selector without modifying the Models page.',
      add: 'Add model provider',
      edit: 'Edit',
      remove: 'Delete',
      customTag: 'Custom',
      proxyTag: 'Proxy',
      conflictTag: 'Route conflict',
      conflictHint: 'Another adapter already owns this provider ID. Remove the duplicate entry on the Models page or use a different ID.',
      keyConfigured: 'API key configured',
      keyMissing: 'API key missing',
      route: 'Provider ID',
      routePlaceholder: 'gemini-custom',
      displayName: 'Display name',
      displayNamePlaceholder: 'Uses the provider ID when empty',
      baseUrl: 'Base URL',
      baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta',
      proxyUrl: 'Proxy URL',
      proxyUrlPlaceholder: 'http://127.0.0.1:7890 or socks5://127.0.0.1:7891',
      proxyUrlPlaceholderDefault: 'Default: {url} (leave blank to inherit)',
      apiKey: 'API key',
      keyKeep: 'Leave blank to keep the saved API key',
      keyPlaceholderNew: 'Enter your API key',
      customSettings: 'Customized settings',
      catalog: 'Models',
      fetch: 'Fetch available models',
      fetching: 'Fetching…',
      addModel: 'Add model',
      removeModel: 'Delete model',
      expandModel: 'Model options',
      reorderModel: 'Reorder model',
      reorderModelHelp: 'Drag to reorder, or use the up and down arrow keys.',
      modelId: 'Model ID',
      modelName: 'Display name',
      modelNamePlaceholder: 'Uses the model ID when empty',
      contextWindow: 'Context window',
      maxTokens: 'Max output tokens',
      inputTypes: 'Input types',
      text: 'Text',
      image: 'Image',
      audio: 'Audio',
      toolMultimodal: 'Tool multimodal',
      imageGen: 'Image generation',
      save: 'Save',
      saving: 'Saving…',
      cancel: 'Cancel',
      picking: 'Choose models',
      pickDesc: 'These are the models available from this provider. Checked models make up the list.',
      pickSearch: 'Search models',
      pickAll: 'Select all',
      pickNone: 'Deselect all',
      pickUpdate: 'Update list',
      pickEmpty: 'No matching models.',
      noModels: 'No models yet. Click "Fetch available models" or add one manually.',
      empty: 'No Gemini providers configured yet.',
      retryPolicy: 'Retry policy',
      retryNormal: 'Transient errors',
      retryAlways: 'All errors',
      retryMaxRetries: 'Max retries',
      retryInitialDelay: 'Initial delay (ms)',
      retryMaxDelay: 'Max delay (ms)',
      retryJitter: 'Jitter ratio',
      hint: 'Models checked for "Image generation" use native Gemini generateContent with full conversation context and return images as attachments.',
      errNeedRoute: 'Enter a provider ID (for example, gemini-custom).',
      errInvalidRoute: 'Provider ID may contain only letters, digits, underscores, and hyphens.',
      errNeedBase: 'Enter a base URL first.',
      errInvalidBase: 'Enter a valid HTTP or HTTPS URL.',
      errInvalidProxy: 'Proxy URL must use http://, https://, or socks5:// with a valid host.',
      errDuplicateModel: 'Duplicate model ID: {id}.',
      errRetryMaxRetries: 'Max retries must be a non-negative whole number.',
      errRetryDelay: 'Initial delay and max delay must be positive numbers.',
      errRetryDelayOrder: 'Initial delay cannot exceed max delay.',
      errRetryJitter: 'Jitter ratio must be a number between 0 and 1.',
      errMissingKey: 'Enter an API key, or save one for this provider first.',
      errDuplicateAdapter: 'Provider ID "{provider}" is already owned by another adapter. Remove the duplicate entry on the Models page or choose a different ID.',
      errDiscoverFailed: 'Failed to fetch models: {detail}',
      errGeneric: 'Operation failed.'
    }

    /** Simplified Chinese copy dictionary (aligned with official DSH Models terminology). */
    var ZH = {
      nav: 'Gemini',
      title: 'Gemini',
      intro: '独立管理自定义 Gemini 原生协议提供商、模型、代理访问与原生生图能力；路由由本插件直接注册到应用模型列表，不会修改「模型」页的任何设置。',
      add: '添加模型提供商',
      edit: '编辑',
      remove: '删除',
      customTag: '自定义',
      proxyTag: '代理',
      conflictTag: '路由冲突',
      conflictHint: '该 Provider ID 已被其他适配器占用，请先在「模型」页删除同名条目或更换标识。',
      keyConfigured: 'API 密钥已配置',
      keyMissing: 'API 密钥缺失',
      route: 'Provider ID',
      routePlaceholder: 'gemini-custom',
      displayName: '显示名称',
      displayNamePlaceholder: '留空时使用 Provider ID',
      baseUrl: 'API 地址',
      baseUrlPlaceholder: 'https://generativelanguage.googleapis.com/v1beta',
      proxyUrl: '代理地址',
      proxyUrlPlaceholder: 'http://127.0.0.1:7890 或 socks5://127.0.0.1:7891',
      proxyUrlPlaceholderDefault: '默认：{url}（留空沿用）',
      apiKey: 'API 密钥',
      keyKeep: '留空沿用已保存的密钥',
      keyPlaceholderNew: '输入 API 密钥',
      customSettings: '自定义设置',
      catalog: '模型目录',
      fetch: '获取可用模型',
      fetching: '获取中…',
      addModel: '添加模型',
      removeModel: '删除模型',
      expandModel: '模型选项',
      reorderModel: '调整模型顺序',
      reorderModelHelp: '拖动排序，或使用上下方向键调整顺序。',
      modelId: '模型 ID',
      modelName: '显示名称',
      modelNamePlaceholder: '留空时使用模型 ID',
      contextWindow: '上下文窗口',
      maxTokens: '最大输出 token 数',
      inputTypes: '输入类型',
      text: '文本',
      image: '图片',
      audio: '音频',
      toolMultimodal: '工具多模态',
      imageGen: '原生生图',
      save: '保存',
      saving: '保存中…',
      cancel: '取消',
      picking: '选择模型',
      pickDesc: '以下是模型提供商的可用模型，勾选的模型即为模型列表。',
      pickSearch: '搜索模型',
      pickAll: '全选',
      pickNone: '取消全选',
      pickUpdate: '更新列表',
      pickEmpty: '没有匹配的模型。',
      noModels: '暂无模型，可点击「获取可用模型」或手动添加。',
      empty: '尚未添加自定义 Gemini 提供商。',
      retryPolicy: '重试策略',
      retryNormal: '仅临时错误',
      retryAlways: '所有错误',
      retryMaxRetries: '最大重试次数',
      retryInitialDelay: '初始延迟 (ms)',
      retryMaxDelay: '最大延迟 (ms)',
      retryJitter: '抖动比例',
      hint: '勾选「原生生图」的模型将使用 Gemini 原生 generateContent 生图，保留完整对话上下文并将生成图片以附件形式返回。',
      errNeedRoute: '请填写 Provider ID（例如 gemini-custom）。',
      errInvalidRoute: 'Provider ID 只能包含字母、数字、下划线和连字符。',
      errNeedBase: '请先填写 API 地址。',
      errInvalidBase: '请输入有效的 HTTP 或 HTTPS 地址。',
      errInvalidProxy: '代理地址必须使用 http://、https:// 或 socks5:// 并包含有效主机名。',
      errDuplicateModel: '模型 ID 重复：{id}。',
      errRetryMaxRetries: '最大重试次数必须是非负整数。',
      errRetryDelay: '初始延迟和最大延迟必须是大于 0 的数字。',
      errRetryDelayOrder: '初始延迟不能大于最大延迟。',
      errRetryJitter: '抖动比例必须在 0 到 1 之间。',
      errMissingKey: '请填写 API 密钥，或先为该提供商保存密钥。',
      errDuplicateAdapter: 'Provider ID「{provider}」已被其他适配器占用，请先在「模型」页删除同名条目或更换标识。',
      errDiscoverFailed: '获取可用模型失败：{detail}',
      errGeneric: '操作失败。'
    }

    function formatTemplate(template, params) {
      if (!params) return template
      return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, function (_, key) {
        return params[key] === undefined || params[key] === null ? '' : String(params[key])
      })
    }

    function createTranslator(ctx) {
      if (ctx && ctx.locale && typeof ctx.locale.bind === 'function') {
        var bound = ctx.locale.bind(LOCALE_NS)
        return function (key, params) {
          try {
            var val = bound(key, params)
            if (typeof val === 'string' && val.length > 0 && val !== key) return val
          } catch (e) { /* fallback */ }
          var fb = ZH[key] || EN[key] || key
          return formatTemplate(fb, params)
        }
      }
      return function (key, params) {
        var isZh = typeof navigator !== 'undefined' && /^zh\b/i.test(String(navigator.language || ''))
        var dict = isZh ? ZH : EN
        return formatTemplate(dict[key] || EN[key] || key, params)
      }
    }

    // 复用官方模型页已注入的样式类（运行时动态探测 CSS Modules 前缀，未命中时回退默认值）
    var FALLBACK_PREFIX = 'zGbnIq_'
    var detectedPrefix = ''
    function detectClassPrefix() {
      if (detectedPrefix) return detectedPrefix
      try {
        var sheets = document.styleSheets || []
        var re = /\.([A-Za-z0-9_-]+_)(?:modelCatalog|credentialDotConfigured|rowCard|editorHeader)\b/
        for (var i = 0; i < sheets.length; i++) {
          var rules
          try { rules = sheets[i].cssRules } catch (e) { continue }
          if (!rules) continue
          for (var j = 0; j < rules.length; j++) {
            var sel = rules[j] && rules[j].selectorText
            if (!sel) continue
            var m = re.exec(sel)
            if (m && m[1]) {
              detectedPrefix = m[1]
              return detectedPrefix
            }
          }
        }
      } catch (e) { /* ignore */ }
      return FALLBACK_PREFIX
    }
    function cls(name) { return detectClassPrefix() + name }

    function url(path) {
      try { return new URL(API_PREFIX + path, document.baseURI).toString() } catch (e) { return '/' + API_PREFIX + path }
    }

    function request(path, body) {
      var init = body === undefined
        ? { headers: { accept: 'application/json' } }
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      return fetch(url(path), init).then(function (r) { return r.json() })
    }

    function isValidHttpUrl(value) {
      try {
        var parsed = new URL(String(value || '').trim())
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch (e) {
        return false
      }
    }

    function isValidProxyUrl(value) {
      var clean = String(value || '').trim()
      if (!clean) return true
      try {
        var parsed = new URL(clean)
        return Boolean(PROXY_PROTOCOLS[parsed.protocol] && parsed.hostname)
      } catch (e) {
        return false
      }
    }

    function translateApiError(j, t) {
      if (!j) return t('errGeneric')
      switch (j.code) {
        case 'MISSING_PROVIDER_ID': return t('errNeedRoute')
        case 'INVALID_PROVIDER_ID': return t('errInvalidRoute')
        case 'MISSING_BASE_URL': return t('errNeedBase')
        case 'INVALID_BASE_URL': return t('errInvalidBase')
        case 'INVALID_PROXY_URL': return t('errInvalidProxy')
        case 'MISSING_API_KEY': return t('errMissingKey')
        case 'DUPLICATE_ADAPTER': return t('errDuplicateAdapter', { provider: j.provider || '' })
        case 'DISCOVER_FAILED': return t('errDiscoverFailed', { detail: j.detail || j.error || '' })
        default: return j.error || t('errGeneric')
      }
    }

    function numStr(v) {
      return v === undefined || v === null ? '' : String(v)
    }

    function Field(props) {
      return jsx.jsxs('label', { className: cls('field'), children: [
        jsx.jsx('span', { className: cls('fieldLabel'), children: props.label }),
        jsx.jsx('input', {
          className: cls('input'),
          type: props.type || 'text',
          autoComplete: props.autoComplete,
          value: props.value || '',
          placeholder: props.placeholder || '',
          onChange: function (e) { props.onChange(e.target.value) }
        })
      ] })
    }

    function ModelField(props) {
      return jsx.jsxs('label', { className: cls('modelField'), children: [
        jsx.jsx('span', { className: cls('modelFieldLabel'), children: props.label }),
        jsx.jsx('input', {
          className: cls('input'),
          type: 'text',
          inputMode: props.inputMode || 'numeric',
          value: props.value === undefined || props.value === null ? '' : String(props.value),
          placeholder: props.placeholder || '',
          onChange: function (e) { props.onChange(e.target.value) }
        })
      ] })
    }

    function Panel(props) {
      var ctx = props.ctx
      var t = props.t

      // Re-render panel when the active DSH UI language changes.
      var localeRevS = React.useState(0)
      var setLocaleRev = localeRevS[1]
      React.useEffect(function () {
        if (!ctx || typeof ctx.on !== 'function') return undefined
        return ctx.on('locale/change', function () {
          setLocaleRev(function (n) { return n + 1 })
        })
      }, [ctx])

      var dataS = React.useState(null)
      var data = dataS[0]
      var setData = dataS[1]

      var draftsS = React.useState({})
      var drafts = draftsS[0]
      var setDrafts = draftsS[1]

      var editingS = React.useState('')
      var editing = editingS[0]
      var setEditing = editingS[1]

      function draftOf(key) { return drafts[key] || null }
      function putDraft(key, value) {
        setDrafts(function (prev) {
          var next = Object.assign({}, prev)
          if (value === null) delete next[key]
          else next[key] = value
          return next
        })
      }
      function closeEditor() {
        clearDrag()
        if (editing) putDraft(editing, null)
        setEditing('')
        setCandidates(null)
        setPicked([])
        setMsg('')
      }

      var openS = React.useState([])
      var openList = openS[0]
      var setOpenList = openS[1]
      function toggleOpen(index) {
        setOpenList(function (prev) {
          var at = prev.indexOf(index)
          if (at < 0) return prev.concat([index])
          var next = prev.slice()
          next.splice(at, 1)
          return next
        })
      }

      var candS = React.useState(null)
      var candidates = candS[0]
      var setCandidates = candS[1]

      var pickedS = React.useState([])
      var picked = pickedS[0]
      var setPicked = pickedS[1]

      var queryS = React.useState('')
      var query = queryS[0]
      var setQuery = queryS[1]

      var msgS = React.useState('')
      var msg = msgS[0]
      var setMsg = msgS[1]

      var busyS = React.useState('')
      var busy = busyS[0]
      var setBusy = busyS[1]

      var dragIdxRef = React.useRef(-1)
      var dragIdxS = React.useState(-1)
      var dragIdx = dragIdxS[0]
      var setDragIdx = dragIdxS[1]

      var dropTargetS = React.useState(null)
      var dropTarget = dropTargetS[0]
      var setDropTarget = dropTargetS[1]

      function clearDrag() {
        dragIdxRef.current = -1
        setDragIdx(-1)
        setDropTarget(null)
      }

      function reload() {
        return request('providers').then(function (j) {
          setData({
            providers: (j && j.ok && j.providers) || {},
            images: (j && j.ok && j.imageModels) || [],
            defaultProxyURL: (j && j.ok && j.defaultProxyURL) || ''
          })
        }).catch(function () { setData({ providers: {}, images: [], defaultProxyURL: '' }) })
      }

      React.useEffect(function () { reload() }, [])

      var providers = (data && data.providers) || {}
      var images = (data && data.images) || []
      var defaultProxyURL = (data && data.defaultProxyURL) || ''
      var ids = Object.keys(providers)

      function startNew() {
        clearDrag()
        setEditing('__new__')
        putDraft('__new__', {
          id: '', displayName: '', baseURL: '', proxyURL: '', apiKey: '', models: [],
          retryPolicy: { mode: 'normal', maxRetries: 3, initialDelayMs: 500, maxDelayMs: 8000, jitterRatio: 0.2 }
        })
        setOpenList([])
        setCandidates(null)
        setPicked([])
        setMsg('')
      }

      var GEMINI_3_PLUS_RE = /gemini-(?:[3-9]|\d{2,})(?:\.\d+)?/i

      function startEdit(id) {
        clearDrag()
        var p = providers[id] || {}
        setEditing(id)
        putDraft(id, {
          id: id,
          displayName: p.displayName || id,
          baseURL: p.baseURL || '',
          proxyURL: p.proxyURL || '',
          apiKey: '',
          models: (p.models || []).map(function (m) {
            return {
              id: m.id,
              name: m.name || m.id,
              contextWindow: m.contextWindow || 1048576,
              maxTokens: m.maxTokens || 8192,
              input: Array.isArray(m.input) && m.input.length > 0 ? m.input.slice() : ['text', 'image'],
              audioInput: m.audioInput !== false,
              multimodalFunctionResponse: typeof m.multimodalFunctionResponse === 'boolean'
                ? m.multimodalFunctionResponse : undefined
            }
          }),
          retryPolicy: Object.assign(
            { mode: 'normal', maxRetries: 3, initialDelayMs: 500, maxDelayMs: 8000, jitterRatio: 0.2 },
            p.retryPolicy || {}
          )
        })
        setOpenList([])
        setCandidates(null)
        setPicked([])
        setMsg('')
      }

      function patch(next) {
        if (!editing) return
        putDraft(editing, Object.assign({}, draftOf(editing) || {}, next))
      }

      function patchModel(index, next) {
        var cur = draftOf(editing)
        if (!cur) return
        var models = (cur.models || []).slice()
        models[index] = Object.assign({}, models[index], next)
        patch({ models: models })
      }

      function removeModel(index) {
        clearDrag()
        var cur = draftOf(editing)
        if (!cur) return
        var models = (cur.models || []).slice()
        models.splice(index, 1)
        patch({ models: models })
        setOpenList([])
      }

      function moveModel(from, to) {
        var cur = draftOf(editing)
        if (!cur) return
        var models = (cur.models || []).slice()
        if (from === to || from < 0 || to < 0 || from >= models.length || to >= models.length) return
        var moved = models.splice(from, 1)[0]
        models.splice(to, 0, moved)
        patch({ models: models })
        setOpenList(function (prev) {
          return prev.map(function (i) {
            if (i === from) return to
            if (from < to && i > from && i <= to) return i - 1
            if (from > to && i >= to && i < from) return i + 1
            return i
          })
        })
      }

      function rowDropHalf(event) {
        var rect = event.currentTarget.getBoundingClientRect()
        return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      }

      function fetchModels() {
        var cur = draftOf(editing)
        if (!cur) return
        var base = String(cur.baseURL || '').trim()
        if (!base) { setMsg(t('errNeedBase')); return }
        if (!isValidHttpUrl(base)) { setMsg(t('errInvalidBase')); return }
        var proxy = String(cur.proxyURL || '').trim()
        if (!isValidProxyUrl(proxy)) { setMsg(t('errInvalidProxy')); return }
        setBusy('fetch')
        setCandidates(null)
        setPicked([])
        setQuery('')
        request('discover', {
          provider: cur.id || undefined,
          baseURL: base,
          proxyURL: proxy,
          apiKey: cur.apiKey || undefined,
          retryPolicy: cur.retryPolicy
        }).then(function (j) {
          if (j && j.ok) {
            setCandidates(j.models || [])
            setPicked((cur.models || []).map(function (m) { return m.id }))
            setMsg('')
          } else {
            setMsg(translateApiError(j, t))
          }
        }).catch(function (e) {
          setMsg(String((e && e.message) || e))
        }).then(function () { setBusy('') })
      }

      function confirmPicks() {
        var cur = draftOf(editing)
        var existingById = {}
        ;((cur && cur.models) || []).forEach(function (m) {
          if (m && m.id) existingById[m.id] = m
        })
        var next = picked.map(function (id) {
          var prev = existingById[id]
          var hit = (candidates || []).filter(function (m) { return m.id === id })[0] || {}
          var input = (prev && Array.isArray(prev.input) && prev.input.length > 0)
            ? prev.input.slice()
            : (Array.isArray(hit.inputModalities) && hit.inputModalities.length > 0 ? hit.inputModalities.slice() : ['text', 'image'])
          return {
            id: id,
            name: (prev && prev.name) || hit.name || id,
            contextWindow: (prev && prev.contextWindow) || hit.contextWindow || 1048576,
            maxTokens: (prev && prev.maxTokens) || hit.maxTokens || 8192,
            input: input,
            audioInput: prev ? prev.audioInput !== false : true,
            multimodalFunctionResponse: prev && typeof prev.multimodalFunctionResponse === 'boolean'
              ? prev.multimodalFunctionResponse : undefined
          }
        })
        clearDrag()
        patch({ models: next })
        setCandidates(null)
        setPicked([])
        setMsg('')
      }

      function validateRetry(rp) {
        if (!rp) return ''
        var maxRetries = Number(rp.maxRetries)
        if (!Number.isInteger(maxRetries) || maxRetries < 0) return t('errRetryMaxRetries')
        var initialDelay = Number(rp.initialDelayMs)
        var maxDelay = Number(rp.maxDelayMs)
        if (!Number.isFinite(initialDelay) || initialDelay <= 0 || !Number.isFinite(maxDelay) || maxDelay <= 0) {
          return t('errRetryDelay')
        }
        if (initialDelay > maxDelay) return t('errRetryDelayOrder')
        var jitter = Number(rp.jitterRatio)
        if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1) return t('errRetryJitter')
        return ''
      }

      function save() {
        var cur = draftOf(editing)
        if (!cur) return
        var id = String(cur.id || '').trim()
        if (!id) { setMsg(t('errNeedRoute')); return }
        if (!PROVIDER_ID_RE.test(id)) { setMsg(t('errInvalidRoute')); return }
        var base = String(cur.baseURL || '').trim()
        if (!base) { setMsg(t('errNeedBase')); return }
        if (!isValidHttpUrl(base)) { setMsg(t('errInvalidBase')); return }
        var proxy = String(cur.proxyURL || '').trim()
        if (!isValidProxyUrl(proxy)) { setMsg(t('errInvalidProxy')); return }
        var retryErr = validateRetry(cur.retryPolicy)
        if (retryErr) { setMsg(retryErr); return }

        var seenIds = {}
        var models = []
        var rawModels = cur.models || []
        for (var i = 0; i < rawModels.length; i++) {
          var m = rawModels[i]
          var mid = String((m && m.id) || '').trim()
          if (!mid) continue
          if (seenIds[mid]) { setMsg(t('errDuplicateModel', { id: mid })); return }
          seenIds[mid] = true
          var modelPayload = {
            id: mid,
            name: String((m && m.name) || mid).trim(),
            contextWindow: Number(m.contextWindow) || 1048576,
            maxTokens: Number(m.maxTokens) || 8192,
            input: Array.isArray(m && m.input) && m.input.length > 0 ? m.input.slice() : ['text', 'image'],
            audioInput: m.audioInput !== false
          }
          if (typeof m.multimodalFunctionResponse === 'boolean') {
            modelPayload.multimodalFunctionResponse = m.multimodalFunctionResponse
          }
          models.push(modelPayload)
        }

        setBusy('save')
        request('providers', {
          id: id,
          displayName: String(cur.displayName || '').trim() || id,
          baseURL: base,
          proxyURL: proxy,
          apiKey: cur.apiKey,
          models: models,
          retryPolicy: cur.retryPolicy
        }).then(function (j) {
          if (!j || !j.ok) { setMsg(translateApiError(j, t)); return }
          closeEditor()
          return reload()
        }).catch(function (e) {
          setMsg(String((e && e.message) || e))
        }).then(function () { setBusy('') })
      }

      function removeProvider(id) {
        setBusy('del:' + id)
        request('providers', { action: 'delete', id: id })
          .then(function (j) {
            if (j && !j.ok) { setMsg(translateApiError(j, t)); return }
            if (editing === id) closeEditor()
            return reload()
          })
          .then(function () { setBusy('') })
          .catch(function (e) {
            setMsg(String((e && e.message) || e))
            setBusy('')
          })
      }

      function toggleImage(modelId, on) {
        var cleanId = String(modelId || '').trim()
        if (!cleanId) return
        var prev = images.slice()
        var next = prev.slice()
        var at = next.indexOf(cleanId)
        if (on && at < 0) next.push(cleanId)
        if (!on && at >= 0) next.splice(at, 1)
        setData(Object.assign({}, data, { images: next }))
        request('image-models', { models: next }).then(function (j) {
          if (!j || !j.ok) {
            setData(Object.assign({}, data, { images: prev }))
            setMsg(translateApiError(j, t))
          }
        }).catch(function (e) {
          setData(Object.assign({}, data, { images: prev }))
          setMsg(String((e && e.message) || e))
        })
      }

      // ---- Model picker modal ----
      var picker = null
      if (candidates) {
        var q = query.trim().toLowerCase()
        var list = candidates.filter(function (m) {
          if (!q) return true
          return String(m.id).toLowerCase().indexOf(q) >= 0
            || String(m.name || '').toLowerCase().indexOf(q) >= 0
        })
        var allVisiblePicked = list.length > 0 && list.every(function (m) {
          return picked.indexOf(m.id) >= 0
        })
        picker = jsx.jsx(Modal, {
          open: true,
          title: t('picking'),
          description: t('pickDesc'),
          closeLabel: t('cancel'),
          className: cls('fetchDialog'),
          onClose: function () { setCandidates(null); setPicked([]) },
          footer: jsx.jsxs(jsx.Fragment, { children: [
            jsx.jsx(Button, {
              variant: 'outline',
              'data-modal-autofocus': true,
              onClick: function () { setCandidates(null); setPicked([]) },
              children: t('cancel')
            }),
            jsx.jsx(Button, { variant: 'primary', onClick: confirmPicks, children: t('pickUpdate') })
          ] }),
          children: jsx.jsxs(jsx.Fragment, { children: [
            jsx.jsxs('div', { className: cls('candidateToolbar'), children: [
              jsx.jsx('input', {
                className: cls('input') + ' ' + cls('candidateSearch'),
                type: 'text',
                value: query,
                placeholder: t('pickSearch'),
                'aria-label': t('pickSearch'),
                onChange: function (e) { setQuery(e.target.value) }
              }),
              jsx.jsx('button', {
                type: 'button',
                className: cls('linkButton'),
                disabled: list.length === 0,
                onClick: function () {
                  if (allVisiblePicked) {
                    var visibleSet = {}
                    list.forEach(function (m) { visibleSet[m.id] = true })
                    setPicked(picked.filter(function (id) { return !visibleSet[id] }))
                  } else {
                    var merged = picked.slice()
                    list.forEach(function (m) {
                      if (merged.indexOf(m.id) < 0) merged.push(m.id)
                    })
                    setPicked(merged)
                  }
                },
                children: allVisiblePicked ? t('pickNone') : t('pickAll')
              })
            ] }),
            list.length
              ? jsx.jsx('ul', { className: cls('candidateList'), children: list.map(function (m) {
                  return jsx.jsx('li', { className: cls('candidate'), children:
                    jsx.jsxs('label', { className: cls('candidateLabel'), children: [
                      jsx.jsx('input', {
                        type: 'checkbox',
                        checked: picked.indexOf(m.id) >= 0,
                        onChange: function () {
                          var next = picked.slice()
                          var at = next.indexOf(m.id)
                          if (at < 0) next.push(m.id)
                          else next.splice(at, 1)
                          setPicked(next)
                        }
                      }),
                      jsx.jsx('span', {
                        className: cls('candidateId'),
                        title: m.name || m.id,
                        children: m.id
                      })
                    ] })
                  }, m.id)
                }) })
              : jsx.jsx('p', { className: cls('candidateEmpty'), role: 'status', children: t('pickEmpty') })
          ] })
        })
      }

      // ---- Inline provider editor ----
      function renderEditor() {
        var draft = draftOf(editing)
        if (!draft) return null
        var isNew = editing === '__new__'
        var models = draft.models || []
        var entries = models.map(function (m, index) {
          var open = openList.indexOf(index) >= 0
          var cleanMid = String(m.id || '').trim()
          var imageOn = cleanMid ? images.indexOf(cleanMid) >= 0 : false
          var inputList = Array.isArray(m.input) && m.input.length > 0 ? m.input : ['text', 'image']
          var imageInputOn = inputList.indexOf('image') >= 0
          var audioInputOn = m.audioInput !== false
          var toolMultimodalOn = typeof m.multimodalFunctionResponse === 'boolean'
            ? m.multimodalFunctionResponse : GEMINI_3_PLUS_RE.test(cleanMid)
          return jsx.jsxs('div', {
            className: cls('modelEntry'),
            'data-dragging': dragIdx === index ? '' : undefined,
            'data-drop-target': dragIdx !== index && dropTarget && dropTarget.index === index ? dropTarget.half : undefined,
            onDragOver: function (e) {
              if (dragIdxRef.current < 0 || busy) return
              e.preventDefault()
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
              var half = rowDropHalf(e)
              setDropTarget(function (prev) {
                return prev && prev.index === index && prev.half === half ? prev : { index: index, half: half }
              })
            },
            onDragLeave: function (e) {
              if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return
              setDropTarget(function (prev) {
                return prev && prev.index === index ? null : prev
              })
            },
            onDrop: function (e) {
              var from = dragIdxRef.current
              if (from < 0 || busy) return
              e.preventDefault()
              var half = rowDropHalf(e)
              var insertion = index + (half === 'after' ? 1 : 0)
              var to = insertion > from ? insertion - 1 : insertion
              moveModel(from, to)
              clearDrag()
            },
            children: [
            jsx.jsxs('div', {
              className: cls('modelRow'),
              'data-expanded': open ? '' : undefined,
              children: [
                jsx.jsx('button', {
                  type: 'button',
                  title: t('reorderModelHelp'),
                  'aria-label': t('reorderModel') + ' ' + String(index + 1),
                  'aria-keyshortcuts': 'ArrowUp ArrowDown',
                  'aria-description': t('reorderModelHelp'),
                  className: cls('iconButton') + ' ' + cls('modelDragHandle'),
                  disabled: Boolean(busy),
                  draggable: !busy,
                  onDragStart: function (e) {
                    dragIdxRef.current = index
                    if (e.dataTransfer) {
                      e.dataTransfer.effectAllowed = 'move'
                      try { e.dataTransfer.setData('text/plain', String(index)) } catch (err) { /* ignore */ }
                      var rowEl = e.currentTarget.closest('.' + cls('modelEntry'))
                      if (rowEl && typeof e.dataTransfer.setDragImage === 'function') {
                        e.dataTransfer.setDragImage(rowEl, 16, 16)
                      }
                    }
                    setDragIdx(index)
                  },
                  onDragEnd: clearDrag,
                  onKeyDown: function (e) {
                    if (busy || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                    e.preventDefault()
                    e.stopPropagation()
                    moveModel(index, index + (e.key === 'ArrowUp' ? -1 : 1))
                  },
                  children: jsx.jsx(IconDrag, { size: 14 })
                }),
                jsx.jsx('input', {
                  className: cls('input'),
                  type: 'text',
                  value: m.id,
                  placeholder: t('modelId'),
                  'aria-label': t('modelId'),
                  onChange: function (e) { patchModel(index, { id: e.target.value }) }
                }),
                jsx.jsx('input', {
                  className: cls('input') + ' ' + cls('modelName'),
                  type: 'text',
                  value: m.name || '',
                  placeholder: t('modelNamePlaceholder'),
                  'aria-label': t('modelName'),
                  onChange: function (e) { patchModel(index, { name: e.target.value }) }
                }),
                jsx.jsx('button', {
                  type: 'button',
                  className: cls('iconButton'),
                  title: t('expandModel'),
                  'aria-label': t('expandModel'),
                  'aria-expanded': open,
                  onClick: function () { toggleOpen(index) },
                  children: open ? jsx.jsx(IconChevron, { size: 14 }) : jsx.jsx(IconChevronRight, { size: 14 })
                }),
                jsx.jsx('button', {
                  type: 'button',
                  className: cls('iconButton'),
                  title: t('removeModel'),
                  'aria-label': t('removeModel'),
                  onClick: function () { removeModel(index) },
                  children: jsx.jsx(IconTrash, { size: 14 })
                })
              ]
            }),
            open ? jsx.jsxs('div', { className: cls('modelAdvanced'), children: [
              jsx.jsx(ModelField, {
                label: t('contextWindow'),
                value: numStr(m.contextWindow),
                onChange: function (v) { patchModel(index, { contextWindow: v }) }
              }),
              jsx.jsx(ModelField, {
                label: t('maxTokens'),
                value: numStr(m.maxTokens),
                onChange: function (v) { patchModel(index, { maxTokens: v }) }
              }),
              jsx.jsxs('fieldset', { className: cls('modelInputTypes'), children: [
                jsx.jsx('legend', { className: cls('modelFieldLabel'), children: t('inputTypes') }),
                jsx.jsxs('div', { className: cls('modelInputChoices'), children: [
                  jsx.jsx(Checkbox, { label: t('text'), checked: true, disabled: true, onChange: function () {} }),
                  jsx.jsx(Checkbox, {
                    label: t('image'),
                    checked: imageInputOn,
                    onChange: function (on) {
                      patchModel(index, { input: on ? ['text', 'image'] : ['text'] })
                    }
                  }),
                  jsx.jsx(Checkbox, {
                    label: t('audio'),
                    checked: audioInputOn,
                    onChange: function (on) {
                      patchModel(index, { audioInput: on })
                    }
                  }),
                  jsx.jsx(Checkbox, {
                    label: t('toolMultimodal'),
                    checked: toolMultimodalOn,
                    onChange: function (on) {
                      patchModel(index, { multimodalFunctionResponse: on })
                    }
                  }),
                  jsx.jsx(Checkbox, {
                    label: t('imageGen'),
                    checked: imageOn,
                    disabled: !cleanMid,
                    onChange: function (on) { toggleImage(cleanMid, on) }
                  })
                ] })
              ] }),
              jsx.jsx('p', { className: cls('advancedHint'), children: t('hint') })
            ] }) : null
          ] }, index)
        })

        return jsx.jsxs('div', { className: cls('editor'), children: [
          jsx.jsxs('div', { className: cls('editorHeader'), children: [
            jsx.jsx('span', { className: cls('editorTitle'), children: draft.displayName || draft.id || t('add') }),
            draft.displayName && draft.id && draft.displayName !== draft.id
              ? jsx.jsx('span', { className: cls('editorRoute'), children: draft.id })
              : null
          ] }),
          jsx.jsx(Field, {
            label: t('apiKey'),
            type: 'password',
            autoComplete: 'off',
            value: draft.apiKey,
            placeholder: isNew ? t('keyPlaceholderNew') : t('keyKeep'),
            onChange: function (v) { patch({ apiKey: v }) }
          }),
          jsx.jsxs('details', { className: cls('customized'), open: true, children: [
            jsx.jsx('summary', { className: cls('customizedSummary'), children: t('customSettings') }),
            jsx.jsxs('div', { className: cls('customizedBody'), children: [
              jsx.jsx(Field, {
                label: isNew ? t('route') : t('displayName'),
                value: isNew ? draft.id : (draft.displayName || ''),
                placeholder: isNew ? t('routePlaceholder') : t('displayNamePlaceholder'),
                onChange: function (v) {
                  if (isNew) patch({ id: v })
                  else patch({ displayName: v })
                }
              }),
              jsx.jsx(Field, {
                label: t('baseUrl'),
                value: draft.baseURL,
                placeholder: t('baseUrlPlaceholder'),
                onChange: function (v) { patch({ baseURL: v }) }
              }),
              jsx.jsx(Field, {
                label: t('proxyUrl'),
                value: draft.proxyURL,
                placeholder: defaultProxyURL
                  ? t('proxyUrlPlaceholderDefault', { url: defaultProxyURL })
                  : t('proxyUrlPlaceholder'),
                onChange: function (v) { patch({ proxyURL: v }) }
              }),
              jsx.jsxs('div', { className: cls('retryBody'), children: [
                jsx.jsxs('label', { className: cls('field'), children: [
                  jsx.jsx('span', { className: cls('fieldLabel'), children: t('retryPolicy') }),
                  jsx.jsxs('select', {
                    className: cls('input') + ' ' + cls('selectInput'),
                    value: (draft.retryPolicy && draft.retryPolicy.mode) || 'normal',
                    onChange: function (e) {
                      patch({ retryPolicy: Object.assign({}, draft.retryPolicy, { mode: e.target.value }) })
                    },
                    children: [
                      jsx.jsx('option', { value: 'normal', children: t('retryNormal') }),
                      jsx.jsx('option', { value: 'always', children: t('retryAlways') })
                    ]
                  })
                ] }),
                jsx.jsx(ModelField, {
                  label: t('retryMaxRetries'),
                  value: numStr(draft.retryPolicy && draft.retryPolicy.maxRetries),
                  onChange: function (v) {
                    patch({ retryPolicy: Object.assign({}, draft.retryPolicy, { maxRetries: v }) })
                  }
                }),
                jsx.jsx(ModelField, {
                  label: t('retryInitialDelay'),
                  value: numStr(draft.retryPolicy && draft.retryPolicy.initialDelayMs),
                  onChange: function (v) {
                    patch({ retryPolicy: Object.assign({}, draft.retryPolicy, { initialDelayMs: v }) })
                  }
                }),
                jsx.jsx(ModelField, {
                  label: t('retryMaxDelay'),
                  value: numStr(draft.retryPolicy && draft.retryPolicy.maxDelayMs),
                  onChange: function (v) {
                    patch({ retryPolicy: Object.assign({}, draft.retryPolicy, { maxDelayMs: v }) })
                  }
                }),
                jsx.jsx(ModelField, {
                  label: t('retryJitter'),
                  inputMode: 'decimal',
                  value: numStr(draft.retryPolicy && draft.retryPolicy.jitterRatio),
                  onChange: function (v) {
                    patch({ retryPolicy: Object.assign({}, draft.retryPolicy, { jitterRatio: v }) })
                  }
                })
              ] }),
              jsx.jsxs('div', { className: cls('modelCatalog'), children: [
                jsx.jsxs('div', { className: cls('modelListHead'), children: [
                  jsx.jsx('div', { className: cls('modelCatalogHeading'), children:
                    jsx.jsx('span', { className: cls('modelCatalogTitle'), children: t('catalog') })
                  }),
                  jsx.jsx('button', {
                    type: 'button',
                    className: cls('linkButton'),
                    disabled: busy === 'fetch',
                    onClick: fetchModels,
                    children: busy === 'fetch' ? t('fetching') : t('fetch')
                  })
                ] }),
                jsx.jsx('div', { className: cls('modelList'), children: entries.length ? entries : jsx.jsx('p', { className: cls('modelEmpty'), children: t('noModels') }) }),
                jsx.jsxs('button', {
                  type: 'button',
                  className: cls('addModelButton'),
                  onClick: function () {
                    patch({ models: models.concat([{ id: '', name: '', contextWindow: 1048576, maxTokens: 8192, input: ['text', 'image'] }]) })
                    setOpenList([models.length])
                  },
                  children: [jsx.jsx(IconPlus, { size: 14 }), t('addModel')]
                })
              ] })
            ] })
          ] }),
          jsx.jsxs('div', { className: cls('editorActions'), children: [
            jsx.jsx('span', { style: { flex: 1 } }),
            jsx.jsx('button', {
              type: 'button',
              className: cls('secondaryButton'),
              onClick: closeEditor,
              children: t('cancel')
            }),
            jsx.jsx('button', {
              type: 'button',
              className: cls('primaryButton'),
              disabled: busy === 'save',
              onClick: save,
              children: busy === 'save' ? t('saving') : t('save')
            })
          ] })
        ] })
      }

      // ---- Provider cards ----
      var cards = ids.map(function (id) {
        var p = providers[id]
        var open = editing === id
        var hasConflict = p.registered === false
        return jsx.jsxs('li', { className: cls('rowCard'), children: [
          jsx.jsxs('div', { className: cls('rowHead'), children: [
            jsx.jsxs('span', { className: cls('rowIdentity'), children: [
              jsx.jsx('span', { className: cls('rowName'), children: p.displayName || id }),
              jsx.jsx('span', { className: cls('rowTag'), children: t('customTag') }),
              p.proxyURL
                ? jsx.jsx('span', { className: cls('rowTag'), title: p.proxyURL, children: t('proxyTag') })
                : null,
              hasConflict
                ? jsx.jsx('span', { className: cls('rowTag'), title: t('conflictHint'), children: t('conflictTag') })
                : null,
              jsx.jsx('span', {
                className: p.hasKey
                  ? cls('credentialDot') + ' ' + cls('credentialDotConfigured')
                  : cls('credentialDot') + ' ' + cls('credentialDotMissing'),
                title: p.hasKey ? t('keyConfigured') : t('keyMissing')
              })
            ] }),
            jsx.jsxs('span', { className: cls('rowActions'), children: [
              jsx.jsx('button', {
                type: 'button',
                className: cls('secondaryButton'),
                onClick: function () { open ? closeEditor() : startEdit(id) },
                children: t('edit')
              }),
              jsx.jsx('button', {
                type: 'button',
                className: cls('dangerButton'),
                disabled: busy === 'del:' + id,
                onClick: function () { removeProvider(id) },
                children: t('remove')
              })
            ] })
          ] }),
          open ? renderEditor() : null
        ] }, id)
      })

      var adding = editing === '__new__'
      var addCard = adding
        ? jsx.jsx('li', { className: cls('rowCard'), children: renderEditor() })
        : null

      return jsx.jsxs('div', { className: cls('section'), children: [
        jsx.jsx('h2', { className: cls('title'), children: t('title') }),
        jsx.jsx('p', { className: cls('intro'), children: t('intro') }),
        jsx.jsxs('ul', { className: cls('rows'), children: [
          cards,
          addCard
        ] }),
        adding
          ? null
          : jsx.jsx('div', { className: cls('addBlock'), children: jsx.jsx('div', { className: cls('addActions'), children:
              jsx.jsxs('button', {
                type: 'button',
                className: cls('addButton'),
                onClick: startNew,
                children: [
                  jsx.jsx(IconPlus, { size: 14 }),
                  t('add')
                ]
              })
            }) }),
        data === null || ids.length || adding ? null : jsx.jsx('p', { className: cls('intro'), children: t('empty') }),
        msg ? jsx.jsx('p', { className: cls('error'), role: 'alert', children: msg }) : null,
        picker
      ] })
    }

    function apply(ctx) {
      try {
        if (ctx && ctx.locale && typeof ctx.locale.register === 'function') {
          var registerLocale = function () {
            return ctx.locale.register(LOCALE_NS, { en: EN, zh: ZH })
          }
          if (typeof ctx.effect === 'function') {
            ctx.effect(registerLocale, 'dsh-gemini-custom: copy dictionaries')
          } else {
            registerLocale()
          }
        }
        var t = createTranslator(ctx)
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'gemini-image-models',
              order: 20,
              label: function () { return t('nav') }
            },
            function () { return jsx.jsx(Panel, { ctx: ctx, t: t }) }
          )
        })
      } catch (e) {
        console.error('[dsh-gemini-custom] failed to register settings section:', e)
      }
    }

    exports.apply = apply
    exports.inject = ['slots', 'locale']
    exports.locales = { en: EN, zh: ZH }
    return module.exports
  }
})
