/**
 * 宿主半区冒烟测试：不需要 DSH 运行。
 *
 * 用一个「严格 Proxy」模拟 Cordis 上下文——读白名单外属性会抛
 * "cannot get property ... without inject"。这正是本项目踩过的坑：
 * 在上下文上探测未注入的服务属性会让整行 fiber 失败。
 *
 * 用法：node scripts/smoke-host.mjs
 */
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const moduleUrl = pathToFileURL(join(here, '..', 'index.js')).href
const mod = await import(moduleUrl)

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

function makeHarness() {
  const routes = new Map()
  const fakeWebServer = {
    register(route) {
      routes.set(route.path, route.handler)
      return () => {}
    }
  }
  const base = {
    llm: {
      async *stream() {},
      listProviders() { return ['deepseek-official', 'deepseek-account'] }
    },
    on() { return () => {} },
    inject(deps, callback) {
      callback(strict({ webServer: fakeWebServer }))
      return () => {}
    },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
    get(name) {
      if (name === 'modelController') {
        return {
          async catalog() {
            return {
              groups: [
                { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' }] },
                { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'DeepSeek-V4' }] }
              ],
              failures: []
            }
          }
        }
      }
      return undefined
    }
  }
  return { ctx: strict(base), routes }
}

async function call(routes, path, { method = 'GET', body = undefined } = {}) {
  const handler = routes.get(path)
  if (handler === undefined) throw new Error('route not registered: ' + path)
  let status = 0
  let payload = ''
  const res = {
    writeHead(code) { status = code },
    end(chunk) { if (chunk !== undefined) payload += chunk.toString() }
  }
  const req = {
    method,
    headers: { host: '127.0.0.1:1234' },
    url: path,
    on(event, listener) {
      if (event === 'data' && body !== undefined) listener(Buffer.from(body))
      if (event === 'end') listener()
      return req
    }
  }
  await handler(req, res)
  return { status, json: payload === '' ? null : JSON.parse(payload) }
}

const { ctx, routes } = makeHarness()
mod.apply(ctx)

const expected = [
  '/approval-brief/config',
  '/approval-brief/models',
  '/approval-brief/effective',
  '/approval-brief/start',
  '/approval-brief/explain',
  '/approval-brief/diag'
]
const missing = expected.filter((path) => !routes.has(path))
if (missing.length > 0) {
  console.error('missing routes: ' + missing.join(', '))
  process.exit(1)
}

const config = await call(routes, '/approval-brief/config')
if (config.status !== 200 || typeof config.json.config.mode !== 'string') {
  console.error('config route failed: ' + JSON.stringify(config))
  process.exit(1)
}

const effective = await call(routes, '/approval-brief/effective')
if (effective.status !== 200 || typeof effective.json.route?.source !== 'string') {
  console.error('effective route failed: ' + JSON.stringify(effective))
  process.exit(1)
}

const models = await call(routes, '/approval-brief/models')
if (models.status !== 200 || models.json.catalogAvailable !== true || models.json.models.length === 0) {
  console.error('models route failed: ' + JSON.stringify(models))
  process.exit(1)
}
if (models.json.models[0].provider !== 'deepseek-account' || models.json.models[0].model !== 'deepseek-flash') {
  console.error('models flattening wrong: ' + JSON.stringify(models.json.models[0]))
  process.exit(1)
}

console.log('smoke ok: routes=' + routes.size + ' mode=' + config.json.config.mode + ' effective=' + effective.json.route.source)
