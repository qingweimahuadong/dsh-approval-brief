/**
 * 自动审批判定的离线单测：不联网、不扫真实会话。
 * 运行：node scripts/smoke-auto.mjs
 */
import { __test } from '../index.js'
import {
  buildReviewUserText,
  isProvablyReadOnlyShell,
  isStructurallyReadOnly,
  parseRiskJson,
  reviewRisk
} from '../auto.js'

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + detail))
}

function args(value) {
  return JSON.stringify(value)
}

function fakeStream(chunks) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    }
  }
}

const okStream = fakeStream([
  { type: 'text-delta', index: 0, text: '{"risk":"medium","reason":"x"}' },
  { type: 'finish', reason: { kind: 'stop' } }
])

// ── 结构只读 ────────────────────────────────────────────────────────────────
check('read 是结构只读', isStructurallyReadOnly('read') === true)
check('grep 是结构只读', isStructurallyReadOnly('grep') === true)
check('bash 不是结构只读', isStructurallyReadOnly('bash') === false)
check('MCP 的 read 不算', isStructurallyReadOnly('mcp__x__read') === false)
check('plugin_manager list_plugins 算只读',
  isStructurallyReadOnly('plugin_manager', '{"action":"list_plugins"}') === true)
check('plugin_manager list_bundles 算只读',
  isStructurallyReadOnly('plugin_manager', { action: 'list_bundles' }) === true)
check('plugin_manager list_version_exemptions 算只读',
  isStructurallyReadOnly('plugin_manager', '{"action":"list_version_exemptions"}') === true)
check('plugin_manager set_plugin 不算只读',
  isStructurallyReadOnly('plugin_manager', '{"action":"set_plugin","target":"x"}') === false)
check('plugin_manager 无实参不算只读', isStructurallyReadOnly('plugin_manager') === false)
check('plugin_manager 实参坏掉不算只读', isStructurallyReadOnly('plugin_manager', 'not-json') === false)

// ── shell 只读判定 ──────────────────────────────────────────────────────────
const shellCases = [
  ['bash', { command: 'cat a.txt' }, true, 'cat'],
  ['bash', { command: 'git status' }, true, 'git status'],
  ['bash', { command: 'git log --oneline' }, true, 'git log'],
  ['pwsh', { command: 'Get-Content C:\\x\\y.log' }, true, 'Get-Content'],
  ['pwsh', { command: 'Get-ChildItem -Force' }, true, 'Get-ChildItem'],
  ['bash', { command: 'git push origin main' }, false, 'git push'],
  ['bash', { command: 'git branch -d feat' }, false, 'git branch -d'],
  ['bash', { command: 'rm -rf build' }, false, 'rm -rf'],
  ['pwsh', { command: 'Set-Content x.txt hello' }, false, 'Set-Content'],
  ['bash', { command: 'echo hi > out.txt' }, false, '重定向'],
  ['bash', { command: 'cat a | tee b' }, false, '管道'],
  ['bash', { command: 'rm a; ls' }, false, '分号'],
  ['bash', { command: 'find . -name x -exec rm {} +' }, false, '-exec'],
  ['bash', { command: 'ls --output=json' }, false, '--output'],
  ['bash', { command: 'cat $(whoami)' }, false, '命令替换'],
  ['read', { command: 'cat a.txt' }, false, '非 shell 工具'],
  ['bash', null, false, '参数不是 JSON']
]
for (const [tool, value, expected, label] of shellCases) {
  const actual = isProvablyReadOnlyShell(tool, value === null ? 'not-json' : args(value))
  check('shell 只读判定：' + label, actual === expected, '实际=' + actual)
}

// DSH 0.3.0-rc.4：Bash 执行层接受省略 description。审批判定只依赖 command，
// 不能因为缺少这个 UI 标签而漏判只读或误放行写命令。
check('rc.4 省略 description：只读 Bash 仍判只读',
  isProvablyReadOnlyShell('bash', args({ command: 'git status' })) === true)
check('rc.4 省略 description：写 Bash 仍判非只读',
  isProvablyReadOnlyShell('bash', args({ command: 'git push origin main' })) === false)

// ── 评审 JSON ───────────────────────────────────────────────────────────────
try {
  const parsed = parseRiskJson('{"risk":"low","reason":"read only"}')
  check('风险 JSON 解析 low', parsed.risk === 'low' && parsed.reason === 'read only')
} catch (error) {
  check('风险 JSON 解析 low', false, String(error))
}
try {
  const parsed = parseRiskJson('分析如下：\n```json\n{"risk":"high","reason":"外发密钥"}\n```')
  check('风险 JSON 能从代码围栏里提取', parsed.risk === 'high')
} catch (error) {
  check('风险 JSON 能从代码围栏里提取', false, String(error))
}
let invalidRejected = false
try {
  parseRiskJson('{"risk":"critical"}')
} catch {
  invalidRejected = true
}
check('非法 risk 被拒绝', invalidRejected === true)
let garbageRejected = false
try {
  parseRiskJson('没有 JSON')
} catch {
  garbageRejected = true
}
check('没有 JSON 被拒绝', garbageRejected === true)

// ── 评审请求素材 ────────────────────────────────────────────────────────────
const userText = buildReviewUserText({
  toolName: 'bash',
  argumentsText: '{"command":"cat /etc/passwd"}',
  reason: 'escalate sandbox to danger-full-access: 查看日志'
})
check('评审素材含工具名', userText.includes('bash'))
check('评审素材含参数', userText.includes('cat /etc/passwd'))
check('评审素材含提权理由', userText.includes('查看日志'))

// ── 评审调用 ────────────────────────────────────────────────────────────────
const llmOk = { stream: () => okStream }
try {
  const verdict = await reviewRisk(llmOk, {
    route: { provider: 'p', model: 'm' },
    toolName: 'bash',
    argumentsText: '{}',
    reason: 'r'
  })
  check('评审调用返回风险', verdict.risk === 'medium' && verdict.reason === 'x')
} catch (error) {
  check('评审调用返回风险', false, String(error))
}

let streamErrorCaught = false
try {
  await reviewRisk({ stream: () => { throw new Error('boom') } }, {
    route: { provider: 'p', model: 'm' },
    toolName: 'bash',
    argumentsText: '{}'
  })
} catch {
  streamErrorCaught = true
}
check('评审调用异常会抛出（交给人工）', streamErrorCaught === true)

let invalidOutputCaught = false
try {
  await reviewRisk({ stream: () => fakeStream([
    { type: 'text-delta', index: 0, text: '这不对劲' },
    { type: 'finish', reason: { kind: 'stop' } }
  ]) }, { route: { provider: 'p', model: 'm' }, toolName: 'bash', argumentsText: '{}' })
} catch {
  invalidOutputCaught = true
}
check('评审输出非法会抛出（交给人工）', invalidOutputCaught === true)

// ── 配置归一化 ──────────────────────────────────────────────────────────────
const defaults = __test.normalizeConfig({})
check('默认自动审批全关', defaults.auto.enabled === false && defaults.auto.readOnly === false && defaults.auto.low === false && defaults.auto.medium === false && defaults.auto.high === false)
check('默认弹窗提示全开', defaults.auto.showReadOnly === true && defaults.auto.showLow === true && defaults.auto.showMedium === true && defaults.auto.showHigh === true)
check('默认未确认免责声明', defaults.auto.disclaimerAcknowledged === false)
const partial = __test.normalizeConfig({ auto: { low: true, readOnly: true } })
check('auto 按字段合并', partial.auto.low === true && partial.auto.readOnly === true && partial.auto.high === false)
const showOff = __test.normalizeConfig({ auto: { enabled: true, readOnly: true, showReadOnly: false } })
check('弹窗提示可关闭', showOff.auto.showReadOnly === false && showOff.auto.showLow === true)
const acknowledged = __test.normalizeConfig({ auto: { disclaimerAcknowledged: true } })
check('免责声明确认状态保留', acknowledged.auto.disclaimerAcknowledged === true)
const invalid = __test.normalizeConfig({ auto: { low: 'yes', high: true, showHigh: 'no' } })
check('非法布尔值被丢弃', invalid.auto.low === false && invalid.auto.high === true && invalid.auto.showHigh === true)
const legacy = __test.normalizeConfig({ enabled: false, mode: 'brief' })
check('旧配置补默认 auto', legacy.auto.enabled === false && legacy.enabled === false && legacy.mode === 'brief')

// ── 会话里找回待决调用 ──────────────────────────────────────────────────────
const fakeAgent = {
  session: {
    snapshotEvents: () => [
      { type: 'turn/start', data: {} },
      { type: 'tool/call', data: { callId: 'a', name: 'bash', arguments: '{"command":"ls"}' } },
      { type: 'tool/call', data: { callId: 'b', name: 'pwsh', arguments: '{"command":"Get-Content x"}' } }
    ]
  }
}
const found = __test.pendingCallOf(fakeAgent, 'b')
check('按 callId 找回实参', found !== null && found.name === 'pwsh' && found.arguments.includes('Get-Content'))
check('找不到 callId 返回 null', __test.pendingCallOf(fakeAgent, 'zzz') === null)
check('没有 session 返回 null', __test.pendingCallOf({}, 'b') === null)

const failed = results.filter((entry) => entry.ok === false)
console.log('')
console.log(failed.length === 0 ? 'ALL PASS (' + results.length + ')' : failed.length + ' FAILED of ' + results.length)
process.exit(failed.length === 0 ? 0 : 1)
