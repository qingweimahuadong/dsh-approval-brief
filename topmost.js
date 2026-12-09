/**
 * dsh-approval-brief —— 置顶提示（Windows 桌面版）的宿主实现。
 *
 * 为什么要单开一个进程：
 *   DSH 桌面版的插件宿主是 Electron 的 Node 子进程（ELECTRON_RUN_AS_NODE），
 *   拿不到 BrowserWindow，也没有任何「开窗 / 置顶 / 系统通知」的官方服务。
 *   唯一可行的做法是由宿主 spawn 一个系统进程（Windows PowerShell + WinForms），
 *   由它显示一个 always-on-top 的小窗。窗口内容是宿主写进状态文件的镜像：
 *   待审批摘要 + 自动通过提示 + 「回到 DSH 处理」/「关闭」两个按钮。
 *
 * 铁律（与 client.js 的审批卡保持一致）：
 *   - 置顶窗只是镜像，不参与裁决。批准/拒绝仍然只能在 DSH 的审批卡里完成，
 *     所以宿主这边永远只在 next() 的外层挂一个镜像，绝不返回审批结果。
 *   - 拿不到能力（非 Windows / 非桌面宿主 / PowerShell 缺失 / helper 启动失败）时
 *     全部静默降级：effective 退回 'in-app'，原因通过 /popup-status 给设置页显示。
 *   - 任何异常都不能影响审批主流程，也不能让宿主启动失败。
 *
 * 状态文件协议（宿主 → helper，UTF-8 JSON，原子替换）：
 *   {
 *     version, hostPid, dshPid, updatedAt, language, signature,
 *     ui: { title, lines: string[], hint, focusLabel, closeLabel },
 *     approvals: [{key, tool, summary, risk}],
 *     notices:   [{seq, tool, level, expiresAt, force}]
 *   }
 *   helper 只认 ui 与 signature；approvals/notices 留给人排查。
 *   所有界面文字由宿主生成（helper 保持纯 ASCII，避开 PowerShell 5.1 的编码坑）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const POPUP_SCOPES = Object.freeze(['in-app', 'topmost'])

const HELPER_SCRIPT = fileURLToPath(new URL('./topmost-popup.ps1', import.meta.url))
const READY_TIMEOUT_MS = 4_000
const NOTICE_TTL_MS = 12_000
const TEST_NOTICE_TTL_MS = 15_000
const EMPTY_IDLE_MS = 10_000
const MAX_APPROVALS_SHOWN = 3
const MAX_NOTICES_SHOWN = 2
const MAX_NOTICE_KEEP = 6
const MAX_SPAWN_PER_MINUTE = 3
const CLIP_SUMMARY = 110
const CLIP_REASON = 160

const RISK_LABELS = {
  zh: { low: '低风险', medium: '中风险', high: '高风险' },
  en: { low: 'low risk', medium: 'medium risk', high: 'high risk' }
}

const LEVEL_LABELS = {
  zh: { readOnly: '只读/查询', low: '低风险', medium: '中风险', high: '高风险' },
  en: { readOnly: 'read-only', low: 'low risk', medium: 'medium risk', high: 'high risk' }
}

const UI_TEXT = {
  zh: {
    titleApproval: 'DSH 审批待处理',
    titleNotice: 'DSH 审批提示',
    approvalLine: (tool, summary, risk) => '待审批 · ' + tool + (summary === '' ? '' : '：' + summary)
      + (risk === '' ? '' : '（' + risk + '）'),
    moreApprovals: (count) => '…还有 ' + String(count) + ' 个待审批',
    noticeLine: (tool, level) => '已自动通过 · ' + (tool === '' ? '审批' : tool) + (level === '' ? '' : ' · ' + level),
    testLine: '测试提示：置顶窗能显示。若你在 DSH 外也能看到它，就说明置顶提示生效。',
    hintApproval: '置顶窗只提醒，不代替你裁决。点「回到 DSH 处理」，在原审批卡里完成「允许一次 / 拒绝」。',
    hintNotice: '以上是自动通过提示，无需操作；点「回到 DSH 处理」可回到 DSH。',
    focus: '回到 DSH 处理',
    close: '关闭'
  },
  en: {
    titleApproval: 'DSH approval waiting',
    titleNotice: 'DSH approval notice',
    approvalLine: (tool, summary, risk) => 'Approval · ' + tool + (summary === '' ? '' : ': ' + summary)
      + (risk === '' ? '' : ' (' + risk + ')'),
    moreApprovals: (count) => '…and ' + String(count) + ' more',
    noticeLine: (tool, level) => 'Auto-approved · ' + (tool === '' ? 'approval' : tool) + (level === '' ? '' : ' · ' + level),
    testLine: 'Test notice: the topmost window can display. If you can see it outside DSH, the mode works.',
    hintApproval: 'This window only mirrors the request. Click "Back to DSH" and allow/reject in the original approval card.',
    hintNotice: 'These are auto-approve notices; nothing to do. Click "Back to DSH" to return.',
    focus: 'Back to DSH',
    close: 'Close'
  }
}

function clipText(text, limit) {
  const value = typeof text === 'string' ? text.trim().replace(/\s+/g, ' ') : ''
  if (value.length <= limit) return value
  return value.slice(0, limit - 1) + '…'
}

function languageOf(value) {
  return value === 'en' ? 'en' : 'zh'
}

/**
 * 把（可能来自会话日志的）工具实参压成一行摘要；失败返回空串，绝不抛。
 * 与 client.js 的 summarizeToolCall 保持同一套取字段偏好。
 * @param {unknown} toolName
 * @param {unknown} argumentsText - JSON 字符串或对象
 * @returns {string}
 */
export function summarizeCall(toolName, argumentsText) {
  let args = argumentsText
  if (typeof args === 'string') {
    if (args.trim() === '') return ''
    try {
      args = JSON.parse(args)
    } catch {
      return clipText(args, CLIP_SUMMARY)
    }
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return ''
  const first = (...keys) => {
    for (const key of keys) {
      const value = args[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return ''
  }
  switch (String(toolName ?? '')) {
    case 'bash':
    case 'pwsh':
      return clipText(first('command', 'cmd', 'script'), CLIP_SUMMARY)
    case 'write':
    case 'edit':
    case 'read':
    case 'read_image':
      return clipText(first('file_path', 'path', 'filePath'), CLIP_SUMMARY)
    case 'glob':
      return clipText(first('pattern', 'glob'), CLIP_SUMMARY)
    case 'grep':
      return clipText(first('pattern', 'query'), CLIP_SUMMARY)
    case 'web_fetch':
      return clipText(first('url'), CLIP_SUMMARY)
    case 'web_search':
      return clipText(Array.isArray(args.queries) ? args.queries.join(' | ') : first('query', 'queries'), CLIP_SUMMARY)
    default: {
      const keys = Object.keys(args)
      if (keys.length === 0) return ''
      const probe = first(...keys.slice(0, 3))
      return clipText(probe === '' ? keys.slice(0, 3).join(', ') : probe, CLIP_SUMMARY)
    }
  }
}

/** 本机 Windows PowerShell 的绝对路径；不存在返回空串。 */
export function powershellPath() {
  if (process.platform !== 'win32') return ''
  const root = process.env.SystemRoot
  const base = typeof root === 'string' && root !== '' ? root : 'C:\\Windows'
  const candidate = join(base, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  try {
    return existsSync(candidate) ? candidate : ''
  } catch {
    return ''
  }
}

/**
 * 静态能力探测：Windows + Electron 桌面宿主 + powershell.exe + helper 脚本。
 * @param {{ forceSupported?: boolean }} [options] - 测试用：跳过「桌面宿主」限制
 * @returns {{ supported: boolean, reason: string }}
 */
export function probeCapability(options = {}) {
  try {
    if (process.platform !== 'win32') {
      return { supported: false, reason: '置顶提示目前只支持 Windows（当前系统：' + process.platform + '）' }
    }
    if (options.forceSupported !== true && process.versions?.electron === undefined) {
      return { supported: false, reason: '置顶提示只在 DSH 桌面版可用；当前宿主是普通 Node（例如 dsh web）' }
    }
    if (powershellPath() === '') {
      return { supported: false, reason: '找不到 powershell.exe，无法显示置顶提示' }
    }
    if (!existsSync(HELPER_SCRIPT)) {
      return { supported: false, reason: '插件文件 topmost-popup.ps1 缺失，无法显示置顶提示' }
    }
    return { supported: true, reason: '' }
  } catch (error) {
    return { supported: false, reason: '能力探测失败：' + String((error && error.message) || error) }
  }
}

/**
 * 生成 helper 要显示的界面文字（纯函数，便于单测）。
 * @param {{ tool: string, summary: string, risk: string }[]} approvals
 * @param {{ tool: string, level: string, test?: boolean }[]} notices
 * @param {string} language - 'zh' | 'en'
 * @returns {{ title: string, lines: string[], hint: string, focusLabel: string, closeLabel: string }}
 */
export function buildPopupUi(approvals, notices, language) {
  const lang = languageOf(language)
  const text = UI_TEXT[lang]
  const riskLabels = RISK_LABELS[lang]
  const levelLabels = LEVEL_LABELS[lang]
  const approvalList = Array.isArray(approvals) ? approvals : []
  const noticeList = Array.isArray(notices) ? notices : []
  const lines = []
  for (const entry of approvalList.slice(0, MAX_APPROVALS_SHOWN)) {
    if (entry === null || typeof entry !== 'object') continue
    const tool = clipText(typeof entry.tool === 'string' && entry.tool !== '' ? entry.tool : 'tool', 40)
    const summary = clipText(entry.summary, CLIP_SUMMARY)
    const risk = typeof entry.risk === 'string' ? (riskLabels[entry.risk] ?? '') : ''
    lines.push(text.approvalLine(tool, summary, risk))
  }
  if (approvalList.length > MAX_APPROVALS_SHOWN) {
    lines.push(text.moreApprovals(approvalList.length - MAX_APPROVALS_SHOWN))
  }
  const shownNotices = noticeList.filter((entry) => entry !== null && typeof entry === 'object').slice(0, MAX_NOTICES_SHOWN)
  for (const entry of shownNotices) {
    if (entry.test === true) {
      lines.push(text.testLine)
      continue
    }
    const tool = clipText(entry.tool, 40)
    const level = typeof entry.level === 'string' ? (levelLabels[entry.level] ?? '') : ''
    lines.push(text.noticeLine(tool, level))
  }
  const hasApprovals = approvalList.length > 0
  return {
    title: hasApprovals ? text.titleApproval : text.titleNotice,
    lines,
    hint: hasApprovals ? text.hintApproval : text.hintNotice,
    focusLabel: text.focus,
    closeLabel: text.close
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

function lastLines(text, limit) {
  const rows = String(text ?? '').split(/\r?\n/).map((row) => row.trim()).filter((row) => row !== '')
  if (rows.length === 0) return ''
  return rows.slice(-Math.max(1, limit)).join(' / ').slice(0, 400)
}

/**
 * 创建一个置顶提示管理器。
 *
 * 生命周期：没有任何待显示内容时不 spawn；有内容时 spawn 一个 helper；
 * 内容清空后 helper 自己退出。helper 死亡会被记为 runtimeError（设置页可见），
 * 后续审批仍然走原卡片，不受影响。
 *
 * @param {{ trace?: (label: string) => void, forceSupported?: boolean, stateDir?: string, readyTimeoutMs?: number, spawn?: boolean }} [options]
 *   `spawn: false` 只给离线单测用：照常写状态文件，但不启动 helper 进程（不开窗）。
 */
export function createTopmostPopup(options = {}) {
  const trace = typeof options.trace === 'function' ? options.trace : () => {}
  const forceSupported = options.forceSupported === true
  const allowSpawn = options.spawn !== false
  const readyTimeoutMs = Number.isFinite(options.readyTimeoutMs) ? options.readyTimeoutMs : READY_TIMEOUT_MS
  const stateDir = typeof options.stateDir === 'string' && options.stateDir !== ''
    ? options.stateDir
    : join(tmpdir(), 'dsh-approval-brief-' + String(process.pid))
  const statePath = join(stateDir, 'popup-state.json')
  const readyPath = join(stateDir, 'popup-ready.json')
  const errorPath = join(stateDir, 'popup-error.txt')

  /** @type {Map<string, {key: string, tool: string, summary: string, risk: string, reason: string, at: string}>} */
  const approvals = new Map()
  /** @type {{seq: number, tool: string, level: string, reason: string, at: number, expiresAt: number, force: boolean, test: boolean}[]} */
  const notices = []
  let noticeSeq = 0
  let anonymousSeq = 0
  let language = 'zh'
  let disposed = false
  let child = null
  let runtimeError = ''
  let flushTimer = null
  let expiryTimer = null
  let spawnTimes = []
  let windowReadySeen = false

  const dshPid = Number.isInteger(process.ppid) && process.ppid > 0 ? process.ppid : 0

  /** helper 的失败原因写到 -ErrorFile（不走 stdout/stderr 管道，沙箱里也能启动）。 */
  function readErrorDetail() {
    try {
      if (!existsSync(errorPath)) return ''
      return lastLines(readFileSync(errorPath, 'utf8'), 1)
    } catch {
      return ''
    }
  }

  function capability() {
    const base = probeCapability({ forceSupported })
    return {
      supported: base.supported,
      reason: runtimeError !== '' ? runtimeError : base.reason
    }
  }

  function available() {
    return capability().supported === true && runtimeError === ''
  }

  /** 配置里选了 topmost 且运行环境可用时才真正生效。 */
  function effective(requested) {
    return requested === 'topmost' && available() ? 'topmost' : 'in-app'
  }

  /** 当前是否应该把提示镜像到置顶窗（宿主内部入口）。 */
  function active(requested) {
    return effective(requested) === 'topmost'
  }

  function setLanguage(value) {
    language = languageOf(value)
  }

  function pruneNotices(now = Date.now()) {
    for (let index = notices.length - 1; index >= 0; index -= 1) {
      if (notices[index].expiresAt <= now) notices.splice(index, 1)
    }
  }

  function hasContent() {
    return approvals.size > 0 || notices.length > 0
  }

  function signatureOf() {
    if (!hasContent()) return ''
    const approvalKeys = [...approvals.keys()].sort()
    const noticeKeys = notices.map((entry) => entry.seq).sort((a, b) => a - b)
    return 'l:' + language + '|a:' + approvalKeys.join(',') + '|n:' + noticeKeys.join(',')
  }

  function snapshot() {
    pruneNotices()
    const approvalList = [...approvals.values()].map((entry) => ({
      key: entry.key, tool: entry.tool, summary: entry.summary, risk: entry.risk
    }))
    const noticeList = notices.map((entry) => ({
      seq: entry.seq,
      tool: entry.tool,
      level: entry.level,
      expiresAt: entry.expiresAt,
      force: entry.force,
      test: entry.test
    }))
    return {
      version: 1,
      hostPid: process.pid,
      dshPid,
      updatedAt: new Date().toISOString(),
      language,
      signature: signatureOf(),
      ui: buildPopupUi(approvalList, noticeList, language),
      approvals: approvalList,
      notices: noticeList
    }
  }

  function writeState() {
    try {
      mkdirSync(stateDir, { recursive: true })
      const payload = JSON.stringify(snapshot(), null, 2) + '\n'
      const tmp = statePath + '.tmp'
      writeFileSync(tmp, payload, 'utf8')
      renameSync(tmp, statePath)
    } catch (error) {
      trace('popup: state write failed: ' + String((error && error.message) || error))
    }
  }

  function scheduleExpiryFlush() {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    pruneNotices()
    if (notices.length === 0 || disposed) return
    const earliest = Math.min(...notices.map((entry) => entry.expiresAt))
    const delay = Math.max(50, earliest - Date.now() + 50)
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      try {
        flushNow()
      } catch (error) {
        trace('popup: expiry flush failed: ' + String((error && error.message) || error))
      }
    }, delay)
    if (typeof expiryTimer.unref === 'function') expiryTimer.unref()
  }

  function spawnHelper() {
    if (disposed || child !== null) return
    if (!hasContent()) return
    if (!available()) return
    const powershell = powershellPath()
    if (powershell === '') {
      runtimeError = '找不到 powershell.exe'
      return
    }
    const now = Date.now()
    spawnTimes = spawnTimes.filter((at) => now - at < 60_000)
    if (spawnTimes.length >= MAX_SPAWN_PER_MINUTE) {
      runtimeError = '置顶提示进程反复退出，已暂停尝试；切换一次显示范围或重启 DSH 后会重试'
      return
    }
    try {
      mkdirSync(stateDir, { recursive: true })
      try {
        rmSync(readyPath, { force: true })
      } catch {
        /* ready 文件删不掉不影响启动 */
      }
      try {
        rmSync(errorPath, { force: true })
      } catch {
        /* error 文件删不掉不影响启动 */
      }
      const args = [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-ExecutionPolicy',
        'Bypass',
        '-File', HELPER_SCRIPT,
        '-StateFile', statePath,
        '-ReadyFile', readyPath,
        '-ErrorFile', errorPath,
        '-HostPid', String(process.pid),
        '-DshPid', String(dshPid)
      ]
      trace('popup: spawn helper pid=' + String(process.pid) + ' dshPid=' + String(dshPid))
      // stdio 全 ignore：helper 的失败原因走 -ErrorFile，宿主不依赖子进程管道
      //（某些受限宿主/沙箱不允许捕获子进程输出，管道模式会直接 EPERM）。
      const proc = spawn(powershell, args, { windowsHide: true, stdio: 'ignore' })
      child = proc
      spawnTimes.push(now)
      windowReadySeen = false
      proc.on('error', (error) => {
        if (child === proc) child = null
        runtimeError = '置顶提示进程启动失败：' + String((error && error.message) || error)
        trace('popup: spawn error: ' + runtimeError)
      })
      proc.on('exit', (code) => {
        if (child === proc) child = null
        if (disposed) return
        if (hasContent() && code !== 0) {
          const detail = readErrorDetail()
          runtimeError = '置顶提示进程异常退出（code ' + String(code) + '）'
            + (detail === '' ? '' : '：' + detail)
          trace('popup: helper exit code=' + String(code) + ' detail=' + detail)
        } else {
          trace('popup: helper exit code=' + String(code))
        }
      })
    } catch (error) {
      child = null
      runtimeError = '置顶提示进程启动失败：' + String((error && error.message) || error)
      trace('popup: spawn failed: ' + runtimeError)
    }
  }

  function flushNow() {
    if (disposed) return
    pruneNotices()
    writeState()
    if (hasContent() && allowSpawn) spawnHelper()
    scheduleExpiryFlush()
  }

  function scheduleFlush() {
    if (disposed || flushTimer !== null) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      try {
        flushNow()
      } catch (error) {
        trace('popup: flush failed: ' + String((error && error.message) || error))
      }
    }, 40)
    if (typeof flushTimer.unref === 'function') flushTimer.unref()
  }

  function beginApproval(entry) {
    if (disposed) return () => {}
    let key = 'anon:' + String(++anonymousSeq)
    try {
      const callId = typeof entry?.callId === 'string' ? entry.callId : ''
      if (callId !== '') key = callId
      const tool = clipText(entry?.tool, 60) || 'tool'
      approvals.set(key, {
        key,
        tool,
        summary: clipText(entry?.summary, CLIP_SUMMARY),
        risk: entry?.risk === 'low' || entry?.risk === 'medium' || entry?.risk === 'high' ? entry.risk : '',
        reason: clipText(entry?.reason, CLIP_REASON),
        at: new Date().toISOString()
      })
      scheduleFlush()
    } catch (error) {
      trace('popup: begin approval failed: ' + String((error && error.message) || error))
      return () => {}
    }
    return () => {
      if (approvals.delete(key)) scheduleFlush()
    }
  }

  function notice(entry) {
    if (disposed) return false
    try {
      noticeSeq += 1
      const at = Date.now()
      const ttl = Number.isFinite(entry?.ttlMs) ? Math.max(1000, entry.ttlMs) : NOTICE_TTL_MS
      notices.push({
        seq: noticeSeq,
        tool: clipText(entry?.tool, 40),
        level: typeof entry?.level === 'string' ? entry.level : '',
        reason: clipText(entry?.reason, CLIP_REASON),
        at,
        expiresAt: at + ttl,
        force: entry?.force === true,
        test: entry?.test === true
      })
      while (notices.length > MAX_NOTICE_KEEP) notices.shift()
      scheduleFlush()
      return true
    } catch (error) {
      trace('popup: notice failed: ' + String((error && error.message) || error))
      return false
    }
  }

  /** 设置页「测试置顶提示」：强制显示一条 15 秒的测试提示，并等窗口真正就绪。 */
  async function testWindow(requested) {
    if (disposed) return { ok: false, reason: '插件已停用' }
    const base = probeCapability({ forceSupported })
    if (base.supported !== true) return { ok: false, reason: base.reason }
    if (requested !== 'topmost') return { ok: false, reason: '请先把「弹窗显示范围」设为「置顶提示」再测试' }
    if (runtimeError !== '') {
      resetRuntime()
      trace('popup: reset runtime error before test')
    }
    const wasRunning = child !== null && existsSync(readyPath)
    if (!notice({ tool: '', level: '', test: true, force: true, ttlMs: TEST_NOTICE_TTL_MS })) {
      return { ok: false, reason: '写不进置顶提示状态文件' }
    }
    spawnHelper()
    if (wasRunning && child !== null) {
      await sleep(250)
      return { ok: true, reason: '' }
    }
    const deadline = Date.now() + readyTimeoutMs
    while (Date.now() < deadline) {
      if (runtimeError !== '') return { ok: false, reason: runtimeError }
      if (existsSync(readyPath) && child !== null) {
        windowReadySeen = true
        return { ok: true, reason: '' }
      }
      await sleep(120)
    }
    return {
      ok: false,
      reason: runtimeError !== '' ? runtimeError : '置顶提示进程未在 ' + String(Math.round(readyTimeoutMs / 1000)) + ' 秒内就绪'
    }
  }

  function status(requested) {
    const cap = capability()
    let ready = false
    try {
      ready = existsSync(readyPath)
    } catch {
      ready = false
    }
    return {
      supported: cap.supported,
      reason: cap.reason,
      runtimeError,
      requested: requested === 'topmost' ? 'topmost' : 'in-app',
      effective: effective(requested),
      helperRunning: child !== null,
      windowReady: ready || windowReadySeen,
      pendingApprovals: approvals.size,
      notices: notices.length,
      language
    }
  }

  function resetRuntime() {
    runtimeError = ''
    spawnTimes = []
  }

  /** 配置变化后（例如语言、显示范围）让 helper 重读一次状态。 */
  function refresh() {
    scheduleFlush()
  }

  /** 用户切回「仅 DSH 窗口内」时立刻撤掉所有置顶内容。 */
  function clear() {
    approvals.clear()
    notices.length = 0
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    if (disposed) return
    writeState()
  }

  function dispose() {
    disposed = true
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    try {
      // 让 helper 看到空状态后退出；随后直接结束进程，避免留下孤儿窗口。
      const empty = { version: 1, hostPid: process.pid, dshPid, updatedAt: new Date().toISOString(), language, signature: '', ui: buildPopupUi([], [], language), approvals: [], notices: [] }
      if (existsSync(stateDir)) {
        writeFileSync(statePath, JSON.stringify(empty, null, 2) + '\n', 'utf8')
      }
    } catch {
      /* 退出清理失败不影响宿主 */
    }
    approvals.clear()
    notices.length = 0
    const proc = child
    child = null
    if (proc !== null) {
      try {
        proc.kill()
      } catch {
        /* 已退出 */
      }
    }
    try {
      rmSync(stateDir, { recursive: true, force: true })
    } catch {
      /* 文件可能仍被 helper 占用，留给系统临时目录清理 */
    }
  }

  return {
    beginApproval,
    notice,
    testWindow,
    status,
    effective,
    active,
    setLanguage,
    resetRuntime,
    refresh,
    clear,
    dispose,
    __debug: { approvals, notices, statePath, readyPath, spawn: spawnHelper }
  }
}

export const __test = { summarizeCall, buildPopupUi, probeCapability, powershellPath, POPUP_SCOPES }
