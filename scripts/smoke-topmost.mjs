/**
 * 置顶提示（弹窗显示范围）的离线单测：不联网、不开窗。
 *
 * 覆盖：
 *   - 配置归一化里的 popupScope（默认 in-app / 接受 topmost / 非法值回退）；
 *   - summarizeCall 与 buildPopupUi 的纯函数行为（中英两套文案、风险、提示）；
 *   - 能力探测与「不可用时自动退回 in-app」的状态上报；
 *   - /popup-status 在普通 Node 宿主（无 Electron）下如实报告不可用；
 *   - topmost-popup.ps1 的 -DryRun（PowerShell 语法、状态文件 JSON 解析）。
 *
 * 用法：node scripts/smoke-topmost.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as indexModule from '../index.js'
import { __test as topmostTest, buildPopupUi, createTopmostPopup, summarizeCall } from '../topmost.js'

const here = dirname(fileURLToPath(import.meta.url))
const hostTest = indexModule.__test
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + detail))
}

// ── 配置归一化 ──────────────────────────────────────────────────────────────
const defaults = hostTest.normalizeConfig({})
check('popupScope 默认 in-app', defaults.popupScope === 'in-app')
check('popupScope 接受 topmost', hostTest.normalizeConfig({ popupScope: 'topmost' }).popupScope === 'topmost')
check('popupScope 接受 in-app', hostTest.normalizeConfig({ popupScope: 'in-app' }).popupScope === 'in-app')
check('popupScope 非法值回退默认', hostTest.normalizeConfig({ popupScope: 'screen' }).popupScope === 'in-app')
check('popupScope 非字符串回退默认', hostTest.normalizeConfig({ popupScope: 1 }).popupScope === 'in-app')
check('popupScope 不影响旧字段', hostTest.normalizeConfig({ popupScope: 'topmost', mode: 'brief', language: 'en' }).mode === 'brief')

// ── 工具摘要 ────────────────────────────────────────────────────────────────
check('bash 摘要取 command', summarizeCall('bash', '{"command":"cat a.txt"}').includes('cat a.txt'))
check('pwsh 摘要取 command', summarizeCall('pwsh', { command: 'Get-Content x.log' }).includes('Get-Content x.log'))
check('write 摘要取 file_path', summarizeCall('write', '{"file_path":"C:\\\\x\\\\y.txt","content":"hi"}').includes('y.txt'))
check('grep 摘要取 pattern', summarizeCall('grep', '{"pattern":"TODO"}') === 'TODO')
check('摘要压缩空白', summarizeCall('bash', '{"command":"echo  a\\n b"}').includes('echo a b'))
check('坏 JSON 也能给摘要', summarizeCall('bash', 'not-json-at-all').includes('not-json'))
check('空实参返回空串', summarizeCall('bash', '') === '')
check('数组实参返回空串', summarizeCall('bash', '[]') === '')

// ── 置顶窗界面文案 ──────────────────────────────────────────────────────────
const zhUi = buildPopupUi(
  [{ tool: 'bash', summary: 'cat /etc/hosts', risk: 'medium' }],
  [{ tool: 'read', level: 'readOnly' }],
  'zh'
)
check('中文标题是待审批', zhUi.title.includes('审批待'))
check('中文行含工具与摘要', zhUi.lines.some((line) => line.includes('bash') && line.includes('/etc/hosts')))
check('中文行含风险', zhUi.lines.some((line) => line.includes('中风险')))
check('中文行含自动通过提示', zhUi.lines.some((line) => line.includes('已自动通过')))
check('中文提示说明不代替裁决', zhUi.hint.includes('不代替你裁决'))
check('中文按钮是回到 DSH', zhUi.focusLabel.includes('回到 DSH'))
const enUi = buildPopupUi([{ tool: 'bash', summary: 'ls', risk: '' }], [], 'en')
check('英文标题待审批', enUi.title.toLowerCase().includes('approval'))
check('英文提示提到 original approval card', enUi.hint.toLowerCase().includes('original approval card'))
check('英文按钮 Back to DSH', enUi.focusLabel === 'Back to DSH')
const manyUi = buildPopupUi(
  Array.from({ length: 5 }, (_, index) => ({ tool: 't' + index, summary: '', risk: '' })),
  [],
  'zh'
)
check('最多展示 3 条并提示还有几条', manyUi.lines.length === 4 && manyUi.lines[3].includes('2'))
const onlyNoticeUi = buildPopupUi([], [{ tool: '', level: '', test: true }], 'zh')
check('只有测试提示时不显示待审批标题', onlyNoticeUi.title.includes('审批提示'))
check('测试提示有明确文案', onlyNoticeUi.lines.some((line) => line.includes('测试提示')))

// ── 能力探测与降级 ──────────────────────────────────────────────────────────
const capability = topmostTest.probeCapability()
check('能力探测返回结构', typeof capability.supported === 'boolean' && typeof capability.reason === 'string')
const forced = topmostTest.probeCapability({ forceSupported: true })
if (process.platform === 'win32') {
  check('Windows 上强制探测可用', forced.supported === true, forced.reason)
} else {
  check('非 Windows 强制探测仍不可用', forced.supported === false)
}
const forcedPopup = createTopmostPopup({ forceSupported: true, stateDir: join(tmpdir(), 'dsh-ab-smoke-' + process.pid) })
const forcedStatus = forcedPopup.status('topmost')
check('强制能力下 effective=topmost', forcedStatus.effective === 'topmost', JSON.stringify(forcedStatus))
check('forceSupported 之外仍受平台限制', process.platform === 'win32' ? forcedStatus.supported === true : forcedStatus.supported === false)
forcedPopup.dispose()
check('普通 Node 宿主报告不可用', capability.supported === false && capability.reason !== '')

// ── 宿主状态机：镜像写进状态文件、清理后归零（spawn:false，不开窗）────────────
const stateDir = mkdtempSync(join(tmpdir(), 'dsh-ab-state-'))
const statePopup = createTopmostPopup({ forceSupported: true, stateDir, spawn: false })
statePopup.setLanguage('zh')
const settleApproval = statePopup.beginApproval({
  callId: 'smoke-call',
  tool: 'bash',
  summary: 'Get-Content x.log',
  risk: 'low',
  reason: '只读查看日志'
})
statePopup.notice({ tool: 'read', level: 'readOnly', ttlMs: 1200 })
await new Promise((resolve) => setTimeout(resolve, 220))
const firstState = JSON.parse(readFileSync(join(stateDir, 'popup-state.json'), 'utf8'))
check('状态文件含待审批镜像', Array.isArray(firstState.approvals) && firstState.approvals.length === 1 && firstState.approvals[0].key === 'smoke-call')
check('状态文件含自动通过镜像', Array.isArray(firstState.notices) && firstState.notices.length === 1)
check('状态文件带 DSH 宿主 PID', firstState.hostPid === process.pid)
check('界面文案说明不代替裁决', String(firstState.ui?.hint ?? '').includes('不代替你裁决'))
check('状态签名非空', String(firstState.signature ?? '') !== '')
const pendingStatus = statePopup.status('topmost')
check('status 报告待审批计数', pendingStatus.pendingApprovals === 1 && pendingStatus.notices === 1)
settleApproval()
await new Promise((resolve) => setTimeout(resolve, 220))
const secondState = JSON.parse(readFileSync(join(stateDir, 'popup-state.json'), 'utf8'))
check('审批结束后待审批镜像清空', secondState.approvals.length === 0 && secondState.notices.length === 1)
await new Promise((resolve) => setTimeout(resolve, 1500))
const thirdState = JSON.parse(readFileSync(join(stateDir, 'popup-state.json'), 'utf8'))
check('提示过期后状态完全清空', thirdState.signature === '' && thirdState.approvals.length === 0 && thirdState.notices.length === 0)
const settleAgain = statePopup.beginApproval({ callId: 'clear-call', tool: 'write', summary: 'C:\\\\x\\\\y.txt' })
await new Promise((resolve) => setTimeout(resolve, 220))
statePopup.clear()
await new Promise((resolve) => setTimeout(resolve, 80))
const clearedState = JSON.parse(readFileSync(join(stateDir, 'popup-state.json'), 'utf8'))
check('切回仅窗口内时 clear 立即清空', clearedState.signature === '' && clearedState.approvals.length === 0)
if (typeof settleAgain === 'function') settleAgain()
statePopup.dispose()
check('dispose 清掉临时状态目录', !existsSync(stateDir))

// ── 宿主接线：topmost 模式下人工审批被镜像、结束即撤；in-app 模式不镜像 ─────────
const tempProfile = mkdtempSync(join(tmpdir(), 'dsh-ab-profile-'))
try {
  const pluginData = join(tempProfile, 'data', 'dsh-approval-brief')
  mkdirSync(pluginData, { recursive: true })
  const pluginConfig = join(pluginData, 'config.json')
  writeFileSync(pluginConfig, JSON.stringify({ popupScope: 'topmost', language: 'zh' }), 'utf8')
  const previousProfileDir = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = tempProfile
  const mirrorStateDir = mkdtempSync(join(tmpdir(), 'dsh-ab-mirror-'))
  const mirrorPopup = createTopmostPopup({ forceSupported: true, stateDir: mirrorStateDir, spawn: false })
  mirrorPopup.setLanguage('zh')
  const fakeStore = {
    entries: new Map(),
    inFlight: new Map(),
    routes: new Map(),
    stats: { seen: 0, generated: 0, failed: 0 },
    autoLog: [],
    autoStats: { approved: 0, manual: 0, failed: 0, busy: 0 },
    autoInFlight: 0,
    autoRiskCache: new Map(),
    autoClients: new Set(),
    autoNoticeSeq: 0,
    popup: mirrorPopup
  }
  const fakeAgent = {
    session: {
      id: 'smoke-session',
      snapshotEvents: () => [
        { type: 'tool/call', data: { callId: 'mirror-call', name: 'bash', arguments: '{"command":"Get-Content x.log"}' } }
      ]
    }
  }
  globalThis.__dshApprovalBrief = fakeStore
  try {
    const close = indexModule.__test.mirrorPendingApproval({
      toolName: 'bash',
      callId: 'mirror-call',
      agent: fakeAgent,
      reason: '查看日志'
    })
    check('审批镜像返回清理函数', typeof close === 'function')
    await new Promise((resolve) => setTimeout(resolve, 220))
    const mirrored = JSON.parse(readFileSync(join(mirrorStateDir, 'popup-state.json'), 'utf8'))
    check('置顶模式：人工审批被镜像', mirrored.approvals.length === 1 && mirrored.approvals[0].key === 'mirror-call')
    check('置顶模式：摘要来自工具实参', String(mirrored.approvals[0].summary).includes('Get-Content'))
    check('置顶模式：标题是待审批', String(mirrored.ui?.title ?? '').includes('审批待'))
    if (typeof close === 'function') close()
    await new Promise((resolve) => setTimeout(resolve, 220))
    const cleared = JSON.parse(readFileSync(join(mirrorStateDir, 'popup-state.json'), 'utf8'))
    check('审批结束后置顶镜像被清理', cleared.approvals.length === 0)
    writeFileSync(pluginConfig, JSON.stringify({ popupScope: 'in-app', language: 'zh' }), 'utf8')
    const disabled = indexModule.__test.mirrorPendingApproval({
      toolName: 'bash',
      callId: 'mirror-call',
      agent: fakeAgent,
      reason: '查看日志'
    })
    check('仅 DSH 窗口内模式不镜像', disabled === null)
  } finally {
    delete globalThis.__dshApprovalBrief
    mirrorPopup.dispose()
    rmSync(mirrorStateDir, { recursive: true, force: true })
    if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfileDir
  }
} finally {
  rmSync(tempProfile, { recursive: true, force: true })
}

// ── /popup-status：普通 Node 宿主如实降级，不假装可用 ───────────────────────
function strict(object) {
  return new Proxy(object, {
    get(target, property) {
      if (property === 'then') return undefined
      if (typeof property === 'symbol') return target[property]
      if (Object.prototype.hasOwnProperty.call(target, property)) return target[property]
      throw new Error('cannot get property "' + String(property) + '" without inject')
    }
  })
}
const routes = new Map()
const fakeWebServer = { register(route) { routes.set(route.path, route.handler); return () => {} } }
const fakeCtx = strict({
  llm: { async *stream() {}, listProviders() { return [] } },
  on() { return () => {} },
  inject(deps, callback) { callback(strict({ webServer: fakeWebServer })); return () => {} },
  effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
  get() { return undefined }
})

async function call(path, options = {}) {
  const handler = routes.get(path)
  if (handler === undefined) throw new Error('route not registered: ' + path)
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) { status = code },
    end(chunk) { if (chunk !== undefined) payload += chunk.toString() }
  }
  const req = {
    method: options.method ?? 'GET',
    headers: { host: '127.0.0.1:1234' },
    url: path,
    on(event, listener) {
      if (event === 'data' && options.body !== undefined) listener(Buffer.from(options.body))
      if (event === 'end') listener()
      return req
    }
  }
  await handler(req, res)
  return { status, json: payload === '' ? null : JSON.parse(payload) }
}

// 用临时 profile（不能动真实 ~/.dsh 配置）：请求 topmost，期望这里如实降级为 in-app。
const routeProfile = mkdtempSync(join(tmpdir(), 'dsh-ab-route-profile-'))
const routeProfilePrevious = process.env.DSH_PROFILE_DIR
try {
  const routeData = join(routeProfile, 'data', 'dsh-approval-brief')
  mkdirSync(routeData, { recursive: true })
  writeFileSync(join(routeData, 'config.json'), JSON.stringify({ popupScope: 'topmost', auto: { enabled: false } }), 'utf8')
  process.env.DSH_PROFILE_DIR = routeProfile
  indexModule.apply(fakeCtx)

  check('注册了 /popup-status', routes.has('/approval-brief/popup-status'))
  check('注册了 /popup-test', routes.has('/approval-brief/popup-test'))
  const statusReply = await call('/approval-brief/popup-status')
  check('popup-status 200', statusReply.status === 200 && statusReply.json.ok === true)
  check('popup-status 回显请求值 topmost', statusReply.json.popupScope === 'topmost')
  check('普通 Node 下 effective 退回 in-app', statusReply.json.effectivePopupScope === 'in-app')
  check('普通 Node 下如实给出原因', statusReply.json.supported === false && String(statusReply.json.reason).length > 0)
  const testReply = await call('/approval-brief/popup-test', { method: 'POST' })
  check('popup-test 在不可用环境下返回 ok:false + 原因', testReply.status === 200 && testReply.json.ok === false && String(testReply.json.reason).length > 0)
  check('popup-test 不谎报生效', testReply.json.requested === 'topmost' && testReply.json.effective === 'in-app')
} finally {
  if (routeProfilePrevious === undefined) delete process.env.DSH_PROFILE_DIR
  else process.env.DSH_PROFILE_DIR = routeProfilePrevious
  rmSync(routeProfile, { recursive: true, force: true })
}

// ── PowerShell helper 的 -DryRun（语法 + 状态文件解析），不开窗 ─────────────
const powershell = topmostTest.powershellPath()
if (process.platform === 'win32' && powershell !== '') {
  const helper = join(here, '..', 'topmost-popup.ps1')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ab-dryrun-'))
  try {
    const statePath = join(dir, 'state.json')
    const readyPath = join(dir, 'ready.json')
    const ui = buildPopupUi([{ tool: 'bash', summary: 'Get-Content x', risk: 'low' }], [], 'zh')
    const state = {
      version: 1,
      hostPid: process.pid,
      dshPid: 0,
      updatedAt: new Date().toISOString(),
      language: 'zh',
      signature: 'l:zh|a:dry|n:1',
      ui,
      approvals: [{ key: 'dry', tool: 'bash', summary: 'Get-Content x', risk: 'low' }],
      notices: []
    }
    writeFileSync(statePath, JSON.stringify(state), 'utf8')
    // 注意：DSH 沙箱禁止 Node 通过管道捕获子进程输出（spawnSync 默认 pipe 会 EPERM），
    // 因此这里用 stdio:'ignore' 起进程，helper 把结果写进 -ResultFile 再读回。
    const resultPath = join(dir, 'dryrun-result.json')
    const run = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-StateFile', statePath, '-ReadyFile', readyPath, '-ResultFile', resultPath, '-HostPid', String(process.pid), '-DryRun'], { stdio: 'ignore', timeout: 30_000, windowsHide: true })
    let parsed = null
    try {
      parsed = JSON.parse(readFileSyncSafe(resultPath))
    } catch {
      parsed = null
    }
    check('helper -DryRun 退出码 0', run.status === 0, 'status=' + String(run.status) + ' error=' + String(run.error?.message ?? ''))
    check('helper -DryRun 能解析状态文件', parsed !== null && parsed.ok === true && parsed.lineCount === ui.lines.length, JSON.stringify(parsed))
    check('helper -DryRun 不写 ready 文件', !existsSync(readyPath))
    const missingResult = join(dir, 'dryrun-missing.json')
    const missing = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-StateFile', join(dir, 'missing.json'), '-ReadyFile', readyPath, '-ResultFile', missingResult, '-HostPid', String(process.pid), '-DryRun'], { stdio: 'ignore', timeout: 30_000, windowsHide: true })
    let missingParsed = null
    try {
      missingParsed = JSON.parse(readFileSyncSafe(missingResult))
    } catch {
      missingParsed = null
    }
    check('helper -DryRun 缺状态文件时如实失败', missing.status === 1 && missingParsed !== null && missingParsed.ok === false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
} else {
  console.log('SKIP helper -DryRun（非 Windows 或找不到 powershell.exe）')
}

function readFileSyncSafe(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

const failed = results.filter((entry) => entry.ok === false)
console.log('')
console.log(failed.length === 0 ? 'ALL PASS (' + results.length + ')' : failed.length + ' FAILED of ' + results.length)
process.exit(failed.length === 0 ? 0 : 1)
