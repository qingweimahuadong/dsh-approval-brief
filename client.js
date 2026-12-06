/**
 * dsh-approval-brief —— 浏览器半区
 *
 * 两个座位：
 *   ① conversation.approval.detail —— 审批卡片里的详情区。官方渲染器在 priority 0，
 *      我们用 -1 遮蔽它（single 座位：priority 更小的那个渲染），代价是命令行那一行
 *      要自己重画。
 *   ② settings.section —— Settings 里的一页「审批解释」：开关、解释模式、模型选择、
 *      测试按钮。
 *
 * 铁律：apply / 注册过程绝不抛。抛异常会让占用同座位的官方包激活失败，
 * 进而拖垮整个 web boot。最坏只允许「卡片里没有说明」。
 */
window.__ModuleLoader__.load({
  id: 'dsh-approval-brief',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/approval-brief'
    const POLL_INTERVAL_MS = 500
    const POLL_LIMIT = 90 // 45s，与宿主 45s 时限对齐
    const TEST_POLL_LIMIT = 60
    const MAX_CODE_CHARS = 8000
    const MAX_CODE_LINES = 120

    const TEXT = {
      title: '授权说明',
      analyzing: '正在用模型分析这次操作…',
      disabled: '说明功能已在「设置 → 审批解释」关闭。',
      failed: '说明生成失败',
      command: '即将执行',
      what: '做什么',
      why: '为什么要这个权限',
      risk: '风险',
      riskReason: '判定理由',
      consequences: '后果',
      advice: '建议',
      riskLow: '低',
      riskMedium: '中',
      riskHigh: '高',
      confidenceMedium: '（意图为推断）',
      noDetail: '这条授权请求没有携带可展示的调用详情。',
      settingsTitle: '审批解释',
      settingsIntro: '审批弹窗出现时，用一个模型生成说明。说明只显示在审批卡片里，不写入会话，也不改变父代理的上下文。',
      enabledLabel: '启用审批解释',
      modeLabel: '解释模式',
      modeFull: '完整（做什么 / 为什么 / 风险 / 后果 / 建议）',
      modeBrief: '简洁（只讲风险与后果，另保留一行建议）',
      modeHint: '简洁模式生成更快、卡片更短；命令行在两种模式下都会显示。',
      languageLabel: '解释语言',
      languageZh: '中文',
      languageEn: 'English',
      languageHint: '说明正文（以及卡片上的标题）使用所选语言；只影响生成与展示，不影响其他设置。',
      effectiveLabel: '当前生效',
      sourceConfig: '手动指定',
      sourceSession: '跟随当前会话',
      sourceDeployment: '部署默认模型',
      sourceNone: '未找到可用模型',
      modelLabel: '解释模型',
      followSession: '跟随当前会话模型',
      noCatalog: '未能读取宿主的模型目录，将保持「跟随当前会话模型」；如需指定，可展开「高级」手动填写。',
      advanced: '高级：手动指定服务方与模型',
      providerLabel: '服务方（provider）',
      providerHint: '服务方：模型服务的提供方，例如 deepseek-account（DeepSeek 账号登录）或 deepseek-official。',
      modelIdLabel: '模型 ID（model）',
      modelHint: '模型 ID：具体模型，例如 deepseek-flash。不知道填什么就保持「跟随当前会话模型」，不用填。',
      useSession: '用当前会话的模型',
      test: '测试一次',
      testing: '测试中…',
      testOk: '测试成功',
      testFail: '测试失败',
      save: '保存',
      saved: '已保存',
      saveFailed: '保存失败',
      loading: '读取中…',
      loadFailed: '读取配置失败'
    }

    // ── 会话快照：取实参与最近的用户指令 ───────────────────────────────────

    function parseArgs(raw) {
      if (typeof raw !== 'string') return raw
      try {
        return JSON.parse(raw)
      } catch {
        return raw
      }
    }

    function summarizeToolCall(name, args) {
      if (args === null || typeof args !== 'object' || Array.isArray(args)) return ''
      const first = (...keys) => {
        for (const key of keys) {
          const value = args[key]
          if (typeof value === 'string' && value.trim() !== '') return value.trim()
        }
        return ''
      }
      const pick = (...keys) => first(...keys) || Object.keys(args).slice(0, 3).join(', ')
      const clipLine = (text) => (text.length > 160 ? text.slice(0, 160) + '…' : text)
      switch (name) {
        case 'bash':
        case 'pwsh':
          return clipLine(first('command', 'cmd', 'script'))
        case 'write':
        case 'edit':
        case 'read':
          return clipLine(pick('file_path', 'path', 'filePath'))
        case 'glob':
          return clipLine(pick('pattern', 'glob'))
        case 'grep':
          return clipLine(pick('pattern', 'query'))
        case 'web_fetch':
          return clipLine(pick('url'))
        case 'web_search':
          return clipLine(Array.isArray(args.queries) ? args.queries.join(' | ') : pick('query', 'queries'))
        default: {
          const keys = Object.keys(args)
          if (keys.length === 0) return ''
          const probe = args[keys[0]]
          return clipLine(typeof probe === 'string' ? probe : keys.join(', '))
        }
      }
    }

    function collectUserText(snapshot) {
      const out = []
      try {
        const nodes = snapshot?.nodes
        if (nodes === undefined || typeof nodes.values !== 'function') return out
        for (const node of nodes.values()) {
          if (node === undefined) continue
          const kind = String(node.kind ?? '')
          if (!kind.includes('user')) continue
          const blocks = node.data?.content ?? node.data?.blocks
          if (!Array.isArray(blocks)) continue
          const text = blocks
            .filter((block) => block !== undefined && block.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text)
            .join('\n')
            .trim()
          if (text !== '') out.push(text.slice(0, 500))
        }
      } catch {
        /* 拿不到就少一点上下文，不影响主功能 */
      }
      return out.slice(-2)
    }

    function correlate(snapshot, callId) {
      if (snapshot === undefined || snapshot === null || callId === undefined) return null
      const nodes = snapshot.nodes
      if (nodes === undefined || typeof nodes.values !== 'function') return null
      let name = ''
      let rawArguments
      let found = false
      for (const node of nodes.values()) {
        if (node === undefined || node.kind !== 'tool-call') continue
        const root = node.data?.root
        if (root === undefined || root === null) continue
        if (String(root.callId) !== String(callId)) continue
        found = true
        if (root.kind === 'tool-result') {
          name = String(root.call?.name ?? root.name ?? '')
          rawArguments = root.call?.argsRaw
        } else {
          name = String(root.name ?? '')
          rawArguments = root.argsRaw
        }
        break
      }
      if (!found) return null
      const args = parseArgs(rawArguments)
      const argumentsJson = typeof args === 'string' ? args : JSON.stringify(args ?? null, null, 2)
      return {
        name,
        arguments: args,
        argumentsJson: argumentsJson === undefined ? '' : argumentsJson,
        summary: summarizeToolCall(name, args),
        recentUser: collectUserText(snapshot)
      }
    }

    function sameCorrelation(a, b) {
      if (a === b) return true
      if (a === null || b === null || a === undefined || b === undefined) return false
      return a.name === b.name && a.summary === b.summary && a.argumentsJson === b.argumentsJson && a.recentUser.length === b.recentUser.length
    }

    function clipCode(text) {
      const lines = String(text ?? '').split(/\r?\n/)
      let result = text ?? ''
      let truncated = false
      if (lines.length > MAX_CODE_LINES) {
        result = lines.slice(0, MAX_CODE_LINES).join('\n')
        truncated = true
      }
      if (result.length > MAX_CODE_CHARS) {
        result = result.slice(0, MAX_CODE_CHARS)
        truncated = true
      }
      return { text: result, truncated }
    }

    // ── 拉取说明 ────────────────────────────────────────────────────────────

    function useAnnotation(callId, payloadRef) {
      const [view, setView] = React.useState({ status: 'idle' })
      React.useEffect(() => {
        if (callId === undefined || callId === null || callId === '') {
          setView({ status: 'none' })
          return undefined
        }
        const controller = new AbortController()
        let live = true
        setView({ status: 'pending' })

        const poll = async () => {
          for (let attempt = 0; attempt < POLL_LIMIT; attempt += 1) {
            if (controller.signal.aborted) return null
            try {
              const response = await fetch(ROUTE + '/explain?call=' + encodeURIComponent(String(callId)), {
                credentials: 'same-origin',
                headers: { accept: 'application/json' },
                signal: controller.signal
              })
              const payload = await response.json()
              if (!live) return null
              if (payload.status === 'ready') {
                setView({ status: 'ready', annotation: payload.annotation })
                return null
              }
              if (payload.status === 'error') {
                setView({ status: 'error', message: String(payload.message ?? '') })
                return null
              }
            } catch {
              /* 网络抖动：继续轮询 */
            }
            await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
          }
          if (live) setView({ status: 'error', message: '生成超时' })
          return null
        }

        const run = async () => {
          try {
            const response = await fetch(ROUTE + '/start', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ callId, ...payloadRef.current }),
              signal: controller.signal
            })
            const started = await response.json()
            if (!live) return
            if (started.status === 'disabled') {
              setView({ status: 'disabled' })
              return
            }
            if (started.status === 'ready') {
              setView({ status: 'ready', annotation: started.annotation })
              return
            }
            if (started.status === 'error') {
              setView({ status: 'error', message: String(started.message ?? '') })
              return
            }
            await poll()
          } catch {
            if (live) setView({ status: 'error', message: '无法连接宿主（插件未加载？）' })
          }
        }
        run()
        return () => {
          live = false
          controller.abort()
        }
      }, [callId])
      return view
    }

    // ── 样式（全部走主题令牌）──────────────────────────────────────────────

    const CSS = `
.dsab-root{display:flex;flex-direction:column;gap:10px;color:var(--dsw-alias-label-primary);font-family:inherit;word-break:break-word}
.dsab-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dsab-tool{font-weight:500;color:var(--dsw-alias-label-primary)}
.dsab-summary{min-width:0;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsab-code{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);border-radius:8px;padding:8px 10px;font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;white-space:pre-wrap;max-height:200px;overflow:auto;margin:0}
.dsab-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dsab-card{border:1px solid var(--dsw-alias-border-l1);border-left:2px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:8px}
.dsab-row{display:flex;flex-direction:column;gap:2px}
.dsab-label{font-size:11px;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary);text-transform:uppercase}
.dsab-value{font-size:13px;line-height:20px;white-space:pre-wrap}
.dsab-riskRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsab-badge{flex:none;border-radius:999px;padding:1px 8px;font-size:11px;line-height:18px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dsab-badge[data-risk=high]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dsab-badge[data-risk=medium]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.dsab-badge[data-risk=low]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.dsab-advice{border-left:2px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-2);border-radius:6px;padding:6px 8px;font-size:13px;line-height:20px}
.dsab-settings{display:flex;flex-direction:column;gap:14px;max-width:720px;padding:4px 2px;color:var(--dsw-alias-label-primary);font-family:inherit}
.dsab-settingsTitle{font-size:16px;font-weight:600;margin:0}
.dsab-settingsIntro{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);margin:0}
.dsab-field{display:flex;flex-direction:column;gap:6px;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.dsab-fieldHead{display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap}
.dsab-fieldLabel{font-size:13px;font-weight:500}
.dsab-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dsab-input,.dsab-select{min-height:30px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px}
.dsab-input{min-width:180px;flex:1}
.dsab-inline{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dsab-switch{display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer}
.dsab-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dsab-btn{min-height:30px;padding:3px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;cursor:pointer}
.dsab-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsab-btn[disabled]{opacity:.5;cursor:default}
.dsab-status{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsab-advanced{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);padding:6px 10px}
.dsab-advanced summary{cursor:pointer;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);list-style:none}
.dsab-advanced summary::-webkit-details-marker{display:none}
.dsab-advanced summary::before{content:'▸';display:inline-block;margin-right:6px;color:var(--dsw-alias-label-tertiary)}
.dsab-advanced[open] summary::before{content:'▾'}
.dsab-advancedBody{display:flex;flex-direction:column;gap:8px;padding:8px 0 4px}
.dsab-testResult{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
`

    function Styles() {
      return h('style', { key: 'dsab-styles' }, CSS)
    }

    /** 卡片内的标签：跟随解释语言，避免中文说明配英文标签或反之。 */
    const CARD_TEXT = {
      zh: {
        command: '即将执行', what: '做什么', why: '为什么要这个权限', risk: '风险',
        riskReason: '判定理由', consequences: '后果', advice: '建议',
        riskLow: '低', riskMedium: '中', riskHigh: '高', confidenceMedium: '（意图为推断）'
      },
      en: {
        command: 'About to run', what: 'What it does', why: 'Why this permission', risk: 'Risk',
        riskReason: 'Why this level', consequences: 'Consequences', advice: 'Recommendation',
        riskLow: 'low', riskMedium: 'medium', riskHigh: 'high', confidenceMedium: '(intent inferred)'
      }
    }

    function cardText(annotation) {
      return CARD_TEXT[annotation !== null && annotation !== undefined && annotation.language === 'en' ? 'en' : 'zh']
    }

    /**
     * 渲染一份说明：完整模式五段，简洁模式两段 + 建议。
     * 审批卡片与设置页的“测试结果”共用，保证两处看到的是同一形态。
     */
    function renderAnnotation(annotation, options = {}) {
      if (annotation === null || typeof annotation !== 'object') return null
      const brief = annotation.mode === 'brief'
      const T = cardText(annotation)
      const riskLabel = { low: T.riskLow, medium: T.riskMedium, high: T.riskHigh }
      const row = (label, value) => (typeof value === 'string' && value.trim() !== '')
        ? h('div', { className: 'dsab-row', key: label },
            h('div', { className: 'dsab-label' }, label),
            h('div', { className: 'dsab-value' }, value))
        : null
      const nodes = []
      if (!brief) {
        nodes.push(row(T.what, annotation.what))
        nodes.push(row(T.why, annotation.why))
      }
      nodes.push(h('div', { className: 'dsab-row', key: 'risk' },
        h('div', { className: 'dsab-label' }, T.risk),
        h('div', { className: 'dsab-riskRow' },
          h('span', { className: 'dsab-badge', 'data-risk': annotation.risk }, riskLabel[annotation.risk] ?? annotation.risk),
          annotation.confidence === 'medium' ? h('span', { className: 'dsab-note' }, T.confidenceMedium) : null)))
      nodes.push(row(T.riskReason, annotation.riskReason))
      nodes.push(row(T.consequences, annotation.consequences))
      if (typeof annotation.advice === 'string' && annotation.advice.trim() !== '') {
        nodes.push(h('div', { className: 'dsab-advice', key: 'advice' }, annotation.advice))
      }
      return h('div', { className: options.className ?? 'dsab-card', key: options.key ?? 'card' }, ...nodes.filter(Boolean))
    }

    // ── ① 审批卡片详情 ──────────────────────────────────────────────────────

    /**
     * @param props.callId - 正在审批的工具调用。
     * @param props.useChat - 会话快照选择器（session 作用域座位提供）。
     */
    function ApprovalBriefDetail({ callId, useChat }) {
      const correlation = typeof useChat === 'function'
        ? useChat((snapshot) => correlate(snapshot, callId), sameCorrelation)
        : null
      const payloadRef = React.useRef({})
      payloadRef.current = {
        toolName: correlation?.name ?? '',
        arguments: correlation?.arguments,
        recentUser: correlation?.recentUser ?? []
      }
      const view = useAnnotation(callId, payloadRef)
      const code = clipCode(correlation?.argumentsJson ?? '')

      const body = []
      if (view.status === 'pending' || view.status === 'idle') {
        body.push(h('div', { className: 'dsab-note', key: 'pending' }, TEXT.analyzing))
      } else if (view.status === 'disabled') {
        body.push(h('div', { className: 'dsab-note', key: 'disabled' }, TEXT.disabled))
      } else if (view.status === 'error') {
        body.push(h('div', { className: 'dsab-note', key: 'error' }, TEXT.failed + '：' + (view.message ?? '未知原因')))
      } else if (view.status === 'ready') {
        body.push(renderAnnotation(view.annotation, { key: 'card' }))
      }

      return h('div', { className: 'dsab-root', 'data-approval-brief': 'detail' },
        h(Styles, { key: 'styles' }),
        h('div', { className: 'dsab-head', key: 'head' },
          h('span', { className: 'dsab-tool' }, cardText(view.status === 'ready' ? view.annotation : undefined).command + ' · ' + (correlation?.name ?? '')),
          code.text === '' ? null : h('span', { className: 'dsab-summary' }, correlation?.summary ?? '')),
        code.text === '' ? h('div', { className: 'dsab-note', key: 'nodetail' }, TEXT.noDetail) : h('pre', { className: 'dsab-code', key: 'code' }, code.text),
        ...body)
    }

    // ── ② 设置页 ────────────────────────────────────────────────────────────

    function SettingsPage() {
      const [config, setConfig] = React.useState(null)
      const [catalog, setCatalog] = React.useState({ providers: [], models: [], catalogAvailable: false })
      const [effective, setEffective] = React.useState(null)
      const [status, setStatus] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [test, setTest] = React.useState({ status: 'idle' })

      const loadAll = React.useCallback(async (live) => {
        try {
          const configResponse = await fetch(ROUTE + '/config', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const configPayload = await configResponse.json()
          if (live()) setConfig(configPayload.config ?? {})
        } catch {
          if (live()) setStatus(TEXT.loadFailed)
        }
        // 模型目录由宿主读取：与输入框右下方的模型菜单同源（modelController.catalog()）。
        try {
          const modelsResponse = await fetch(ROUTE + '/models', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const modelsPayload = await modelsResponse.json()
          if (live()) {
            setCatalog({
              providers: Array.isArray(modelsPayload.providers) ? modelsPayload.providers : [],
              models: Array.isArray(modelsPayload.models) ? modelsPayload.models : [],
              catalogAvailable: modelsPayload.catalogAvailable === true,
              notes: Array.isArray(modelsPayload.notes) ? modelsPayload.notes : []
            })
          }
        } catch {
          /* 目录拿不到时只保留跟随会话 */
        }
        try {
          const effectiveResponse = await fetch(ROUTE + '/effective', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const effectivePayload = await effectiveResponse.json()
          if (live()) setEffective(effectivePayload)
        } catch {
          /* 显示不了“当前生效”不影响保存 */
        }
      }, [])

      React.useEffect(() => {
        let mounted = true
        loadAll(() => mounted)
        return () => { mounted = false }
      }, [loadAll])

      const persist = async (next) => {
        setBusy(true)
        setStatus('')
        try {
          const response = await fetch(ROUTE + '/config', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(next)
          })
          const payload = await response.json()
          if (payload.ok === true) {
            setConfig(payload.config)
            setStatus(TEXT.saved)
            try {
              const effectiveResponse = await fetch(ROUTE + '/effective', { credentials: 'same-origin', headers: { accept: 'application/json' } })
              setEffective(await effectiveResponse.json())
            } catch {
              /* 生效行保持旧值 */
            }
          } else {
            setStatus(TEXT.saveFailed)
          }
        } catch {
          setStatus(TEXT.saveFailed)
        } finally {
          setBusy(false)
        }
      }

      /** 任何改动立即保存：不要求用户再点一次“保存”。 */
      const update = (patch) => {
        const next = { ...(config ?? {}), ...patch }
        setConfig(next)
        persist(next)
      }

      const runTest = async () => {
        setTest({ status: 'running' })
        const callId = 'test-' + Math.random().toString(36).slice(2, 10)
        try {
          await fetch(ROUTE + '/start', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              callId,
              toolName: 'example',
              arguments: { note: '这是一次设置页的测试，不涉及真实操作' },
              reason: '测试解释模型是否可用',
              recentUser: []
            })
          })
          for (let attempt = 0; attempt < TEST_POLL_LIMIT; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 1000))
            const response = await fetch(ROUTE + '/explain?call=' + encodeURIComponent(callId), { credentials: 'same-origin', headers: { accept: 'application/json' } })
            const payload = await response.json()
            if (payload.status === 'ready') {
              setTest({ status: 'ready', annotation: payload.annotation })
              return
            }
            if (payload.status === 'error') {
              setTest({ status: 'error', message: String(payload.message ?? '') })
              return
            }
          }
          setTest({ status: 'error', message: '生成超时' })
        } catch {
          setTest({ status: 'error', message: '请求失败' })
        }
      }

      if (config === null) {
        return h('div', { className: 'dsab-settings' }, h(Styles, { key: 'styles' }), h('div', { className: 'dsab-note' }, TEXT.loading))
      }

      const hasModel = String(config.provider ?? '') !== '' && String(config.model ?? '') !== ''
      const selectValue = hasModel ? String(config.provider) + '|' + String(config.model) : ''
      const route = effective?.route ?? { provider: '', model: '', source: 'none' }
      const sourceLabel = route.source === 'config' ? TEXT.sourceConfig
        : route.source === 'session' ? TEXT.sourceSession
        : route.source === 'deployment' ? TEXT.sourceDeployment
        : TEXT.sourceNone
      const effectiveText = route.provider === '' || route.model === ''
        ? sourceLabel
        : route.provider + ' / ' + route.model + '（' + sourceLabel + '）'

      return h('div', { className: 'dsab-settings' },
        h(Styles, { key: 'styles' }),
        h('h2', { className: 'dsab-settingsTitle', key: 'title' }, TEXT.settingsTitle),
        h('p', { className: 'dsab-settingsIntro', key: 'intro' }, TEXT.settingsIntro),
        h('div', { className: 'dsab-field', key: 'enabled' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, TEXT.enabledLabel),
            h('label', { className: 'dsab-switch' },
              h('input', {
                type: 'checkbox',
                checked: config.enabled === true,
                onChange: (event) => update({ enabled: event.target.checked })
              }),
              h('span', null, config.enabled === true ? '开' : '关')))),
        h('div', { className: 'dsab-field', key: 'mode' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, TEXT.modeLabel)),
          h('select', {
            className: 'dsab-select',
            value: String(config.mode ?? 'full'),
            onChange: (event) => update({ mode: event.target.value })
          },
            h('option', { value: 'full' }, TEXT.modeFull),
            h('option', { value: 'brief' }, TEXT.modeBrief)),
          h('div', { className: 'dsab-hint' }, TEXT.modeHint)),
        h('div', { className: 'dsab-field', key: 'language' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, TEXT.languageLabel)),
          h('select', {
            className: 'dsab-select',
            value: String(config.language ?? 'zh'),
            onChange: (event) => update({ language: event.target.value })
          },
            h('option', { value: 'zh' }, TEXT.languageZh),
            h('option', { value: 'en' }, TEXT.languageEn)),
          h('div', { className: 'dsab-hint' }, TEXT.languageHint)),
        h('div', { className: 'dsab-field', key: 'model' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, TEXT.modelLabel),
            h('span', { className: 'dsab-status' }, TEXT.effectiveLabel + '：' + effectiveText)),
          h('select', {
            className: 'dsab-select',
            value: selectValue,
            onChange: (event) => {
              const value = event.target.value
              if (value === '') update({ provider: '', model: '' })
              else {
                const index = value.indexOf('|')
                update({ provider: value.slice(0, index), model: value.slice(index + 1) })
              }
            }
          },
            h('option', { value: '' }, TEXT.followSession),
            ...(hasModel && !catalog.models.some((entry) => entry.provider === config.provider && entry.model === config.model)
              ? [h('option', { key: 'configured', value: selectValue }, String(config.provider) + ' / ' + String(config.model) + '（当前设置）')]
              : []),
            ...catalog.models.map((entry) => h('option', { key: entry.provider + '|' + entry.model, value: entry.provider + '|' + entry.model }, (entry.providerName ?? entry.provider) + ' · ' + (entry.name ?? entry.model)))),
          catalog.catalogAvailable ? null : h('div', { className: 'dsab-hint' }, TEXT.noCatalog),
          catalog.catalogAvailable || !Array.isArray(catalog.notes) || catalog.notes.length === 0
            ? null
            : h('div', { className: 'dsab-hint' }, catalog.notes.join('；'))),
        h('div', { className: 'dsab-field', key: 'effort' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, '思考强度')),
          h('select', {
            className: 'dsab-select',
            value: String(config.reasoningEffort ?? 'max'),
            onChange: (event) => update({ reasoningEffort: event.target.value })
          },
            h('option', { value: 'low' }, 'low'),
            h('option', { value: 'high' }, 'high'),
            h('option', { value: 'max' }, 'max'))),
        h('div', { className: 'dsab-field', key: 'test' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, '验证')),
          h('div', { className: 'dsab-hint' }, '用当前设置生成一次示例说明（不弹审批、不影响真实会话），用来确认模型可用。'),
          h('div', { className: 'dsab-actions' },
            h('button', { type: 'button', className: 'dsab-btn', onClick: runTest, disabled: test.status === 'running' }, test.status === 'running' ? TEXT.testing : TEXT.test),
            test.status === 'error' ? h('span', { className: 'dsab-status' }, TEXT.testFail + '：' + (test.message ?? '')) : null),
          test.status === 'ready' ? renderAnnotation(test.annotation, { className: 'dsab-testResult', key: 'testResult' }) : null),
        h('div', { className: 'dsab-actions', key: 'actions' },
          busy ? h('span', { className: 'dsab-status' }, '保存中…') : null,
          status === '' ? null : h('span', { className: 'dsab-status' }, status)))
    }

    // ── 注册 ────────────────────────────────────────────────────────────────

    const LOG_PREFIX = '[approval-brief]'

    function install(ctx, slotName, options, component, effectName) {
      try {
        if (ctx?.slots === undefined || typeof ctx.slots.inject !== 'function') return
        ctx.effect(
          () => ctx.slots.inject(slotName, () => {
            try {
              return ctx.slots.register({ name: slotName, ...options }, component)
            } catch (error) {
              console.error(LOG_PREFIX + ' 注册 ' + slotName + ' 失败:', error)
              return undefined
            }
          }),
          effectName
        )
      } catch (error) {
        console.error(LOG_PREFIX + ' 注入 ' + slotName + ' 失败:', error)
      }
    }

    function apply(ctx) {
      try {
        // single 座位：priority -1 遮蔽官方渲染器（更低优先级渲染），命令由本组件重画。
        install(ctx, 'conversation.approval.detail', { priority: -1 }, ApprovalBriefDetail, 'approval-brief: approval detail')
        install(ctx, 'settings.section', { id: 'approval-brief', order: 90, label: () => TEXT.settingsTitle }, SettingsPage, 'approval-brief: settings section')
      } catch (error) {
        console.error(LOG_PREFIX + ' 安装失败（降级为无说明）:', error)
      }
    }

    return { inject: ['slots'], apply, __debug: { correlate, sameCorrelation, summarizeToolCall, renderAnnotation } }
  }
})
