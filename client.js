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
    const { createPortal } = require('react-dom')
    const h = React.createElement

    const ROUTE = '/approval-brief'
    const POLL_INTERVAL_MS = 500
    const POLL_LIMIT = 90 // 45s，与宿主 45s 时限对齐
    const START_RETRIES = 4 // 宿主重载/插件启停的窗口内，/start 可能短暂 404
    const START_RETRY_DELAY_MS = 600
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
      hostUnavailable: '连不上插件宿主（可能正在重载或已停用），稍后可点“重试”',
      retry: '重试',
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
      loadFailed: '读取配置失败',
      autoTitle: '自动审批（危险）',
      autoIntro: '命中下面的开关时，审批卡片不再出现，操作直接执行；任何不确定都会退回人工审批。',
      autoMaster: '启用自动审批',
      autoHighWarn: '⚠ 开启高风险后，敏感数据外发、改凭据这类操作也会直接执行，没有任何人工确认。',
      autoReadOnlyLabel: '只读 / 查询（只看不动）',
      autoReadOnlyHint: '读文件、看图、搜索、查看目录内容（ls/dir）、会话检索、网页查询、列插件清单，以及能证明只读的 shell 命令（cat、Get-Content、git status 等）。',
      autoLowLabel: '低风险（会动但可回滚）',
      autoLowHint: '项目内新建/编辑文件、格式化/lint/测试/构建、非破坏性 git（add/commit/branch/stash）、清理本会话自己创建的对象。由评审模型判定。',
      autoMediumLabel: '中风险',
      autoMediumHint: '删除/覆盖既有文件、force push/改写历史、生产环境读写/部署、对外发送、改权限或系统设置。由评审模型判定。',
      autoHighLabel: '高风险（强烈不建议）',
      autoHighHint: '敏感数据外发、改凭据、把敏感文件移出工作区。DSH 自带 Auto review 对高风险是硬拒绝。由评审模型判定。',
      autoLogTitle: '最近自动审批记录',
      autoLogEmpty: '还没有自动审批记录。',
      autoLogRefresh: '刷新',
      autoOutcomeAllowed: '已自动通过',
      autoOutcomeManual: '交回人工',
      autoRiskLabel: { low: '低风险', medium: '中风险', high: '高风险' },
      autoSourceLabel: { 'readonly-tool': '只读工具', 'readonly-shell': '只读命令', reviewer: '评审模型' },
      autoShowLabel: '弹窗提示',
      autoShowHint: '开启后自动通过仍会显示网页右下角的通知（插件自己的浮层，不是原生审批卡）；关闭则静默放行。',
      autoShowDisabled: '先开启这一级的自动通过',
      autoAllowLabel: '自动通过',
      confirmMediumTitle: '开启中风险自动审批？',
      confirmMediumWarn: '中风险操作包括删除/覆盖既有文件、force push、生产环境读写、对外发送、修改权限或系统设置。开启后，这些操作会由模型判断后自动放行，不再等待你手动确认。',
      confirmHighTitle: '开启高风险自动审批？（强烈不建议）',
      confirmHighWarn: '高风险包括把密钥、凭据、隐私数据发到外部，修改凭据存储，把敏感文件移出工作区。开启后，这类操作可能直接执行，没有任何人工确认。DSH 自带的 Auto review 对高风险是硬拒绝。',
      confirmDisclaimerOpen: '展开免责声明',
      confirmDisclaimerClose: '收起免责声明',
      confirmAckLabel: '我已阅读免责说明，自愿承担风险。',
      confirmAckError: '请先勾选「我已阅读免责说明，自愿承担风险」',
      confirmCancel: '取消',
      confirmSubmit: '二次确认',
      noticeTitle: '已自动通过',
      noticeDismiss: '关闭通知',
      noticeCountdown: '{n} 秒后关闭',
      noticeLevel: { readOnly: '只读/查询', low: '低风险', medium: '中风险', high: '高风险' },
      autoTestNotice: '发一条测试通知',
      autoTestNoticeNoClient: '没有在线页面，刷新后重试',
      autoTestNoticeFailed: '发送失败',
      autoTestNoticeSent: '已发送，注意右下角',
      popupScopeLabel: '弹窗显示范围',
      popupScopeInApp: '仅 DSH 窗口内（默认）',
      popupScopeTopmost: '置顶提示：切到其他程序 / 全屏也能看到',
      popupScopeHint: '「仅 DSH 窗口内」时，审批说明与自动通过提示只出现在 DSH 页面里（与原来一致）。「置顶提示」会在 DSH 窗口不在前台时，用系统置顶小窗显示待审批摘要与自动通过提示，并提供「回到 DSH 处理」按钮；批准 / 拒绝仍然只能在原审批卡里完成，置顶窗只做提醒。',
      popupScopeActive: '当前：置顶提示已生效（有提示时才会弹出小窗）。',
      popupScopeInAppActive: '当前：仅 DSH 窗口内。',
      popupScopeUnsupported: '当前环境不支持置顶提示：{reason}。已自动退回「仅 DSH 窗口内」。',
      popupStatusUnavailable: '读不到置顶提示状态（宿主可能正在重载或还没加载新版本），暂时按「仅 DSH 窗口内」处理。',
      popupScopeUnknownReason: '未知原因',
      popupTest: '测试置顶提示',
      popupTesting: '正在打开…',
      popupTestOk: '已弹出置顶小窗（15 秒后自动消失）；在 DSH 外也能看到即生效',
      popupTestFail: '置顶提示不可用'
    }

    // ── 免责声明（长文折叠；勾选框二次确认）────────────────────────────────

    const DISCLAIMER_PREVIEW = '本功能由模型判断风险并自动放行权限请求，判断可能出错；开启后命中等级的操作将直接执行，可能造成数据丢失或泄露。'

    const DISCLAIMER_TEXT = [
      '本功能由模型判断风险并自动放行权限请求，判断可能出错（漏判、误判，或被工具参数中的提示注入影响）。',
      '开启后，命中等级的操作将不再等待你手动确认，可能直接执行删除、覆盖、对外发送、修改系统权限等操作。',
      '请自行评估风险，只在你信任当前任务与当前模型时开启。所有自动通过都会写入本地审计日志（auto-approve.log）；你随时可以关闭开关恢复人工审批。',
      '由此产生的数据丢失、泄露或其他后果由使用者自行承担，插件作者不提供任何担保。'
    ].join('\n')

    // ── 自动通过通知（SSE → 右下角浮层，直接用 DOM 渲染）──────────────────
    // 不依赖 React 槽位：只要客户端模块加载、EventSource 连上，通知就一定可见。

    let noticeLayer = null
    const activeNotices = new Map()
    const noticeTimers = new Map()
    const NOTICE_DURATION_MS = 12_000

    function ensureNoticeLayer() {
      if (noticeLayer !== null && noticeLayer.isConnected === true) return noticeLayer
      noticeLayer = document.createElement('div')
      noticeLayer.dataset.approvalBriefNotices = '1'
      Object.assign(noticeLayer.style, {
        position: 'fixed',
        right: '18px',
        bottom: '18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        zIndex: '2147483646',
        maxWidth: '340px'
      })
      document.body.appendChild(noticeLayer)
      return noticeLayer
    }

    function removeNotice(seq) {
      const card = activeNotices.get(seq)
      const timer = noticeTimers.get(seq)
      if (timer !== undefined) {
        try { window.clearInterval(timer) } catch { /* 已清理 */ }
        noticeTimers.delete(seq)
      }
      if (card === undefined) return
      activeNotices.delete(seq)
      try { card.remove() } catch { /* 已移除 */ }
    }

    function renderNotice(notice) {
      if (notice === null || typeof notice !== 'object' || typeof document === 'undefined') return
      const seq = typeof notice.seq === 'number' ? notice.seq : Date.now()
      if (activeNotices.has(seq)) return
      const layer = ensureNoticeLayer()
      const card = document.createElement('div')
      Object.assign(card.style, {
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        color: 'var(--dsw-alias-label-primary, #111)',
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.15))',
        borderRadius: '10px',
        padding: '10px 12px',
        boxShadow: '0 10px 30px rgba(0,0,0,.18)',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        fontSize: '12px',
        lineHeight: '18px',
        fontFamily: 'var(--dsw-font-family, inherit)'
      })
      const head = document.createElement('div')
      Object.assign(head.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' })
      const title = document.createElement('span')
      title.textContent = TEXT.noticeTitle
      Object.assign(title.style, { fontWeight: '600', color: 'var(--dsw-alias-state-error-primary, #b42318)' })
      const close = document.createElement('button')
      close.type = 'button'
      close.textContent = '×'
      close.title = TEXT.noticeDismiss
      Object.assign(close.style, {
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        color: 'var(--dsw-alias-label-tertiary, #888)',
        fontSize: '16px',
        lineHeight: '1',
        padding: '0 2px'
      })
      close.addEventListener('click', () => removeNotice(seq))
      head.append(title, close)

      const row = document.createElement('div')
      const levelLabel = (TEXT.noticeLevel && TEXT.noticeLevel[notice.level]) || String(notice.level === undefined ? '' : notice.level)
      const sourceLabel = (TEXT.autoSourceLabel && TEXT.autoSourceLabel[notice.source]) || String(notice.source === undefined ? '' : notice.source)
      row.textContent = [String(notice.tool === undefined ? '' : notice.tool), levelLabel, sourceLabel].join(' · ')
      Object.assign(row.style, { color: 'var(--dsw-alias-label-secondary, #666)' })
      card.append(head, row)

      if (typeof notice.reason === 'string' && notice.reason !== '') {
        const reason = document.createElement('div')
        reason.textContent = notice.reason
        Object.assign(reason.style, { color: 'var(--dsw-alias-label-tertiary, #888)', whiteSpace: 'pre-wrap' })
        card.append(reason)
      }

      const countdown = document.createElement('div')
      Object.assign(countdown.style, {
        color: 'var(--dsw-alias-label-tertiary, #888)',
        fontSize: '11px'
      })
      let remain = Math.max(1, Math.round(NOTICE_DURATION_MS / 1000))
      countdown.textContent = TEXT.noticeCountdown.replace('{n}', String(remain))
      card.append(countdown)

      layer.appendChild(card)
      activeNotices.set(seq, card)
      while (activeNotices.size > 3) {
        const oldest = activeNotices.keys().next()
        if (oldest.done === true) break
        removeNotice(oldest.value)
      }
      if (typeof window !== 'undefined') {
        const timer = window.setInterval(() => {
          remain -= 1
          if (remain <= 0) {
            removeNotice(seq)
            return
          }
          countdown.textContent = TEXT.noticeCountdown.replace('{n}', String(remain))
        }, 1000)
        noticeTimers.set(seq, timer)
      }
    }

    let autoEvents = null
    function startAutoEvents() {
      if (typeof window === 'undefined' || typeof window.EventSource !== 'function') return
      if (autoEvents !== null) return
      try {
        autoEvents = new window.EventSource(ROUTE + '/events')
        autoEvents.addEventListener('auto', (event) => {
          let data = null
          try { data = JSON.parse(event.data) } catch { data = null }
          if (data === null || typeof data !== 'object') return
          renderNotice(data)
          // 回执只用于宿主排障：确认这条通知真的送达了页面。
          try {
            void fetch(ROUTE + '/notice-ack', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ seq: data.seq })
            })
          } catch {
            /* 回执失败不影响通知 */
          }
        })
      } catch (error) {
        console.error(LOG_PREFIX + ' 通知流连接失败:', error)
        autoEvents = null
      }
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

    function useAnnotation(callId, payloadRef, attempt) {
      const [view, setView] = React.useState({ status: 'idle' })
      React.useEffect(() => {
        if (callId === undefined || callId === null || callId === '') {
          setView({ status: 'none' })
          return undefined
        }
        const controller = new AbortController()
        let live = true
        setView({ status: 'pending' })

        const hostUnavailable = () => {
          if (live) setView({ status: 'error', message: TEXT.hostUnavailable })
        }

        const poll = async () => {
          let failures = 0
          for (let attemptIndex = 0; attemptIndex < POLL_LIMIT; attemptIndex += 1) {
            if (controller.signal.aborted) return null
            try {
              const response = await fetch(ROUTE + '/explain?call=' + encodeURIComponent(String(callId)), {
                credentials: 'same-origin',
                headers: { accept: 'application/json' },
                signal: controller.signal
              })
              if (!response.ok) {
                failures += 1
              } else {
                failures = 0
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
              }
            } catch {
              failures += 1
            }
            if (failures >= 10) {
              hostUnavailable()
              return null
            }
            await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
          }
          if (live) setView({ status: 'error', message: '生成超时' })
          return null
        }

        const startWithRetry = async () => {
          let lastError = null
          for (let attemptIndex = 0; attemptIndex < START_RETRIES; attemptIndex += 1) {
            if (controller.signal.aborted) return null
            try {
              const response = await fetch(ROUTE + '/start', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({ callId, force: attempt > 0, ...payloadRef.current }),
                signal: controller.signal
              })
              if (!response.ok) {
                let detail = null
                try { detail = await response.json() } catch { detail = null }
                if (detail !== null && typeof detail === 'object' && detail.status === 'error') return detail
                throw new Error('HTTP ' + String(response.status))
              }
              return await response.json()
            } catch (error) {
              lastError = error
              if (attemptIndex + 1 < START_RETRIES) {
                await new Promise((resolve) => setTimeout(resolve, START_RETRY_DELAY_MS))
              }
            }
          }
          throw lastError ?? new Error('start failed')
        }

        const run = async () => {
          try {
            const started = await startWithRetry()
            if (!live || started === null) return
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
            hostUnavailable()
          }
        }
        run()
        return () => {
          live = false
          controller.abort()
        }
      }, [callId, attempt])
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
.dsab-warn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}
.dsab-advanced{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);padding:6px 10px}
.dsab-advanced summary{cursor:pointer;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);list-style:none}
.dsab-advanced summary::-webkit-details-marker{display:none}
.dsab-advanced summary::before{content:'▸';display:inline-block;margin-right:6px;color:var(--dsw-alias-label-tertiary)}
.dsab-advanced[open] summary::before{content:'▾'}
.dsab-advancedBody{display:flex;flex-direction:column;gap:8px;padding:8px 0 4px}
.dsab-testResult{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
.dsab-auto{border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;background:var(--dsw-alias-bg-base)}
.dsab-autoHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsab-autoTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-state-error-primary)}
.dsab-autoWarn{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dsab-autoRow{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.dsab-autoRow:first-of-type{border-top:none}
.dsab-autoText{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsab-autoLog{display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-height:180px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px 8px}
.dsab-autoLogRow{display:flex;gap:8px;flex-wrap:wrap}
.dsab-autoLogRow[data-outcome=allowed]{color:var(--dsw-alias-state-error-primary)}
.dsab-autoSwitches{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end}
.dsab-modalMask{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:2147483647}
.dsab-modal{width:min(520px,calc(100vw - 40px));max-height:calc(100vh - 80px);overflow:auto;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:10px;box-shadow:0 18px 50px rgba(0,0,0,.28);font-family:inherit;font-size:13px}
.dsab-modalTitle{font-size:15px;font-weight:600}
.dsab-modalWarn{font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary)}
.dsab-disclaimer{font-size:12px;line-height:19px;white-space:pre-wrap;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-layer-2)}
.dsab-ackRow{display:flex;align-items:center;gap:8px;font-size:13px;line-height:20px;cursor:pointer;border-radius:8px;padding:4px 6px;border:1px solid transparent}
.dsab-ackRow[data-error="1"]{border-color:var(--dsw-alias-state-error-primary)}
.dsab-shake{animation:dsab-shake .45s ease-in-out}
@keyframes dsab-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-6px)}40%{transform:translateX(6px)}60%{transform:translateX(-4px)}80%{transform:translateX(4px)}}
@media (prefers-reduced-motion: reduce){.dsab-shake{animation:none}}
.dsab-ackError{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dsab-modalActions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.dsab-btnPrimary{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:#fff}
.dsab-btnPrimary:hover{filter:brightness(1.05)}
.dsab-noticeWrap{position:fixed;right:18px;bottom:18px;display:flex;flex-direction:column;gap:8px;z-index:2147483646;max-width:340px}
.dsab-notice{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;box-shadow:0 10px 30px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px}
.dsab-noticeHead{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsab-noticeTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-state-error-primary)}
.dsab-noticeClose{background:0 0;border:none;color:var(--dsw-alias-label-tertiary);font-size:16px;line-height:1;cursor:pointer;padding:0 2px}
.dsab-noticeRow{color:var(--dsw-alias-label-secondary)}
.dsab-noticeReason{color:var(--dsw-alias-label-tertiary);white-space:pre-wrap}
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
      const [attempt, setAttempt] = React.useState(0)
      const correlation = typeof useChat === 'function'
        ? useChat((snapshot) => correlate(snapshot, callId), sameCorrelation)
        : null
      const payloadRef = React.useRef({})
      payloadRef.current = {
        toolName: correlation?.name ?? '',
        arguments: correlation?.arguments,
        recentUser: correlation?.recentUser ?? []
      }
      const view = useAnnotation(callId, payloadRef, attempt)
      const code = clipCode(correlation?.argumentsJson ?? '')

      const body = []
      if (view.status === 'pending' || view.status === 'idle') {
        body.push(h('div', { className: 'dsab-note', key: 'pending' }, TEXT.analyzing))
      } else if (view.status === 'disabled') {
        body.push(h('div', { className: 'dsab-note', key: 'disabled' }, TEXT.disabled))
      } else if (view.status === 'error') {
        body.push(h('div', { className: 'dsab-note', key: 'error' }, TEXT.failed + '：' + (view.message ?? '未知原因')))
        body.push(h('button', {
          type: 'button',
          className: 'dsab-btn',
          key: 'retry',
          onClick: () => setAttempt((value) => value + 1)
        }, TEXT.retry))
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
      const [autoLog, setAutoLog] = React.useState({ entries: [], stats: null })
      const [confirmLevel, setConfirmLevel] = React.useState(null)
      const [ackChecked, setAckChecked] = React.useState(false)
      const [ackError, setAckError] = React.useState('')
      const [shake, setShake] = React.useState(false)
      const [disclaimerOpen, setDisclaimerOpen] = React.useState(false)
      const [noticeTest, setNoticeTest] = React.useState('')
      const [popup, setPopup] = React.useState(undefined)
      const [popupTest, setPopupTest] = React.useState('')

      /** 置顶提示的能力 / 生效状态：拿不到就按「不可用」显示，不阻塞设置页。 */
      const loadPopup = React.useCallback(async () => {
        try {
          const response = await fetch(ROUTE + '/popup-status', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const payload = await response.json()
          setPopup(payload !== null && typeof payload === 'object' ? payload : null)
        } catch {
          setPopup(null)
        }
      }, [])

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
        try {
          const logResponse = await fetch(ROUTE + '/auto-log?limit=20', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const logPayload = await logResponse.json()
          if (live()) {
            setAutoLog({
              entries: Array.isArray(logPayload.entries) ? logPayload.entries : [],
              stats: logPayload.stats ?? null
            })
          }
        } catch {
          /* 记录读不到不影响其它设置 */
        }
      }, [])

      React.useEffect(() => {
        let mounted = true
        loadAll(() => mounted)
        void loadPopup()
        return () => { mounted = false }
      }, [loadAll, loadPopup])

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
            void loadPopup()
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

      /** auto 是嵌套对象：按字段合并，别把其它开关一起重置。 */
      const updateAuto = (key, value) => {
        const current = config ?? {}
        const auto = current.auto !== null && typeof current.auto === 'object' ? current.auto : {}
        update({ auto: { ...auto, [key]: value } })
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

      const runPopupTest = async () => {
        setPopupTest('running')
        try {
          const response = await fetch(ROUTE + '/popup-test', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json' }
          })
          const payload = await response.json()
          if (payload.ok === true) setPopupTest(TEXT.popupTestOk)
          else setPopupTest(TEXT.popupTestFail + '：' + String(payload.reason ?? TEXT.popupScopeUnknownReason))
          void loadPopup()
        } catch {
          setPopupTest(TEXT.popupTestFail)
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

      const auto = config.auto !== null && typeof config.auto === 'object'
        ? {
            enabled: false,
            readOnly: false,
            low: false,
            medium: false,
            high: false,
            showReadOnly: true,
            showLow: true,
            showMedium: true,
            showHigh: true,
            disclaimerAcknowledged: false,
            ...config.auto
          }
        : {
            enabled: false,
            readOnly: false,
            low: false,
            medium: false,
            high: false,
            showReadOnly: true,
            showLow: true,
            showMedium: true,
            showHigh: true,
            disclaimerAcknowledged: false
          }
      const autoRows = [
        ['readOnly', TEXT.autoReadOnlyLabel, TEXT.autoReadOnlyHint],
        ['low', TEXT.autoLowLabel, TEXT.autoLowHint],
        ['medium', TEXT.autoMediumLabel, TEXT.autoMediumHint],
        ['high', TEXT.autoHighLabel, TEXT.autoHighHint]
      ]
      const showKeyOf = (level) => level === 'readOnly' ? 'showReadOnly'
        : level === 'low' ? 'showLow'
        : level === 'medium' ? 'showMedium'
        : 'showHigh'

      // 弹窗显示范围：请求值来自配置；实际是否生效以宿主 /popup-status 为准
      // （非 Windows 桌面 / 缺 PowerShell / helper 启动失败都会自动退回 in-app）。
      const popupScope = config.popupScope === 'topmost' ? 'topmost' : 'in-app'
      const popupLoaded = popup !== undefined
      const popupEffective = popupLoaded && popup !== null
        ? (popup.effectivePopupScope === 'topmost' || popup.effective === 'topmost' ? 'topmost' : 'in-app')
        : (popup === null ? 'in-app' : popupScope)
      const popupIssue = popupScope !== 'topmost'
        ? ''
        : (popup === null
            ? TEXT.popupStatusUnavailable
            : (popupLoaded && popupEffective !== 'topmost'
                ? TEXT.popupScopeUnsupported.replace('{reason}', String(popup.runtimeError || popup.reason || TEXT.popupScopeUnknownReason))
                : ''))
      const popupStateLabel = popupIssue !== '' || !popupLoaded || popup === null || popupScope !== 'topmost'
        ? ''
        : (popupEffective === 'topmost'
            ? TEXT.popupScopeActive
            : TEXT.popupScopeInAppActive)

      /** 中/高先开确认窗，确认后才真正保存。 */
      const toggleAuto = (level, value) => {
        if (value === true && (level === 'medium' || level === 'high') && auto[level] !== true) {
          setConfirmLevel(level)
          setAckChecked(auto.disclaimerAcknowledged === true)
          setAckError('')
          setShake(false)
          setDisclaimerOpen(false)
          return
        }
        updateAuto(level, value)
      }

      const submitConfirm = () => {
        if (confirmLevel === null) return
        if (ackChecked !== true) {
          setAckError(TEXT.confirmAckError)
          setShake(true)
          if (typeof window !== 'undefined') window.setTimeout(() => setShake(false), 600)
          return
        }
        update({ auto: { ...auto, [confirmLevel]: true, disclaimerAcknowledged: true } })
        setConfirmLevel(null)
        setAckError('')
      }

      const sendTestNotice = async () => {
        try {
          const response = await fetch(ROUTE + '/test-notice', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json' }
          })
          const payload = await response.json()
          const clients = Number(payload.clients)
          if (Number.isFinite(clients) && clients > 0) setNoticeTest(TEXT.autoTestNoticeSent)
          else setNoticeTest(TEXT.autoTestNoticeNoClient)
        } catch {
          setNoticeTest(TEXT.autoTestNoticeFailed)
        }
      }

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
        h('div', { className: 'dsab-field', key: 'auto' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-autoTitle' }, TEXT.autoTitle),
            h('label', { className: 'dsab-switch' },
              h('input', {
                type: 'checkbox',
                checked: auto.enabled === true,
                onChange: (event) => updateAuto('enabled', event.target.checked)
              }),
              h('span', null, auto.enabled === true ? '开' : '关'))),
          h('div', { className: 'dsab-hint' }, TEXT.autoIntro),
          auto.enabled === true ? h('div', { className: 'dsab-autoWarn' }, TEXT.autoHighWarn) : null,
          h('div', { className: 'dsab-actions' },
            h('button', {
              type: 'button',
              className: 'dsab-btn',
              onClick: sendTestNotice
            }, TEXT.autoTestNotice),
            noticeTest === '' ? null : h('span', { className: 'dsab-status' }, noticeTest)),
          h('div', { className: 'dsab-auto' },
            autoRows.map(([key, label, hint]) => h('div', { className: 'dsab-autoRow', key },
              h('div', { className: 'dsab-autoText' },
                h('span', { className: 'dsab-fieldLabel' }, label),
                h('span', { className: 'dsab-hint' }, hint)),
              h('div', { className: 'dsab-autoSwitches' },
                h('label', { className: 'dsab-switch' },
                  h('input', {
                    type: 'checkbox',
                    checked: auto[key] === true,
                    disabled: auto.enabled !== true,
                    onChange: (event) => toggleAuto(key, event.target.checked)
                  }),
                  h('span', null, TEXT.autoAllowLabel)),
                h('label', {
                  className: 'dsab-switch',
                  title: auto[key] === true ? TEXT.autoShowHint : TEXT.autoShowDisabled
                },
                  h('input', {
                    type: 'checkbox',
                    checked: auto[showKeyOf(key)] === true,
                    disabled: auto.enabled !== true || auto[key] !== true,
                    onChange: (event) => updateAuto(showKeyOf(key), event.target.checked)
                  }),
                  h('span', null, TEXT.autoShowLabel))))),
            h('div', { className: 'dsab-fieldHead' },
              h('span', { className: 'dsab-fieldLabel' }, TEXT.autoLogTitle),
              h('button', {
                type: 'button',
                className: 'dsab-btn',
                onClick: () => { void loadAll(() => true) }
              }, TEXT.autoLogRefresh)),
            autoLog.entries.length === 0
              ? h('div', { className: 'dsab-hint' }, TEXT.autoLogEmpty)
              : h('div', { className: 'dsab-autoLog' },
                autoLog.entries.slice().reverse().map((entry, index) => h('div', {
                  className: 'dsab-autoLogRow',
                  key: 'auto-' + index,
                  'data-outcome': entry.outcome
                },
                  h('span', null, typeof entry.at === 'string' ? entry.at.slice(11, 19) : ''),
                  h('span', null, String(entry.tool ?? '')),
                  h('span', null, (TEXT.autoRiskLabel && TEXT.autoRiskLabel[entry.risk]) ?? String(entry.risk ?? '')),
                  h('span', null, (TEXT.autoSourceLabel && TEXT.autoSourceLabel[entry.source]) ?? String(entry.source ?? '')),
                  h('span', null, entry.outcome === 'allowed' ? TEXT.autoOutcomeAllowed : TEXT.autoOutcomeManual)))))),
        h('div', { className: 'dsab-field', key: 'popup' },
          h('div', { className: 'dsab-fieldHead' },
            h('span', { className: 'dsab-fieldLabel' }, TEXT.popupScopeLabel)),
          h('select', {
            className: 'dsab-select',
            value: popupScope,
            onChange: (event) => {
              setPopupTest('')
              update({ popupScope: event.target.value })
            }
          },
            h('option', { value: 'in-app' }, TEXT.popupScopeInApp),
            h('option', { value: 'topmost' }, TEXT.popupScopeTopmost)),
          h('div', { className: 'dsab-hint' }, TEXT.popupScopeHint),
          popupIssue === '' ? null : h('div', { className: 'dsab-warn' }, popupIssue),
          popupScope === 'in-app'
            ? null
            : h('div', { className: 'dsab-actions' },
              h('button', {
                type: 'button',
                className: 'dsab-btn',
                onClick: runPopupTest,
                disabled: popupTest === 'running'
              }, popupTest === 'running' ? TEXT.popupTesting : TEXT.popupTest),
              popupTest !== '' && popupTest !== 'running' ? h('span', { className: 'dsab-status' }, popupTest) : null),
          popupStateLabel === '' ? null : h('div', { className: 'dsab-hint' }, popupStateLabel)),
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
          status === '' ? null : h('span', { className: 'dsab-status' }, status)),
        confirmLevel === null ? null : createPortal(h('div', { className: 'dsab-modalMask', key: 'confirm-mask' },
          h('div', { className: 'dsab-modal' },
            h('div', { className: 'dsab-modalTitle' }, confirmLevel === 'high' ? TEXT.confirmHighTitle : TEXT.confirmMediumTitle),
            h('div', { className: 'dsab-modalWarn' }, confirmLevel === 'high' ? TEXT.confirmHighWarn : TEXT.confirmMediumWarn),
            h('button', {
              type: 'button',
              className: 'dsab-btn',
              onClick: () => setDisclaimerOpen((was) => !was)
            }, disclaimerOpen ? TEXT.confirmDisclaimerClose : TEXT.confirmDisclaimerOpen),
            h('div', { className: 'dsab-disclaimer' }, disclaimerOpen ? DISCLAIMER_TEXT : DISCLAIMER_PREVIEW),
            h('label', {
              className: 'dsab-ackRow' + (shake ? ' dsab-shake' : ''),
              'data-error': ackError === '' ? '0' : '1'
            },
              h('input', {
                type: 'checkbox',
                checked: ackChecked,
                onChange: (event) => {
                  setAckChecked(event.target.checked)
                  if (event.target.checked) setAckError('')
                }
              }),
              h('span', null, TEXT.confirmAckLabel)),
            ackError === '' ? null : h('div', { className: 'dsab-ackError' }, ackError),
            h('div', { className: 'dsab-modalActions' },
              h('button', {
                type: 'button',
                className: 'dsab-btn',
                onClick: () => { setConfirmLevel(null); setAckError('') }
              }, TEXT.confirmCancel),
              h('button', {
                type: 'button',
                className: 'dsab-btn dsab-btnPrimary',
                onClick: submitConfirm
              }, TEXT.confirmSubmit)))), document.body))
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
      startAutoEvents()
      try {
        ctx.effect(() => () => {
          if (autoEvents !== null) {
            try { autoEvents.close() } catch { /* 已关 */ }
            autoEvents = null
          }
        }, 'approval-brief: auto events')
      } catch (error) {
        console.error(LOG_PREFIX + ' 通知流清理注册失败:', error)
      }
    }

    return { inject: ['slots'], apply, __debug: { correlate, sameCorrelation, summarizeToolCall, renderAnnotation } }
  }
})
