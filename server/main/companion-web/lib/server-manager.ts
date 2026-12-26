import { cookies, headers } from 'next/headers'

const tokenCookie = 'companion_web_token'
const refreshCookie = 'companion_web_refresh'
const managerBase = () => (process.env.MANAGER_API_BASE_URL || 'http://127.0.0.1:8002/zixuan').replace(/\/$/, '')
const secureCookies = () => process.env.NODE_ENV === 'production'

export interface ManagerResult<T = unknown> {
  ok: boolean
  /** HTTP status to answer the browser with. */
  status: number
  /** manager-api 的业务错误码，成功时为 0。 */
  code: number
  message: string
  data: T | null
}

interface AppTokens {
  accessToken: string
  expiresIn: number
  refreshToken: string
  refreshExpiresIn: number
}

/** 内网、本机和链路本地地址：这些是我们自己的代理，不是访客。 */
function internalAddress(address: string) {
  const value = address.toLowerCase()
  if (value === '::1' || value.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(value)) return true
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(value)
  if (!v4) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

/**
 * 浏览器的来源地址。manager-api 按来源地址限制短信发送和匿名事件的频率，不转发的话所有用户会共用本服务的地址。
 *
 * X-Forwarded-For 最前面几个值是浏览器自己能写的，最后面是我们自己的反向代理追加的。所以从右往左找，
 * 跳过内网代理，取第一个外网地址：反向代理用 $remote_addr 覆盖或用 $proxy_add_x_forwarded_for 追加时都拿到真实地址，
 * 浏览器在前面伪造的值不起作用。
 */
async function clientAddress() {
  const incoming = await headers()
  const hops = (incoming.get('x-forwarded-for') || '').split(',').map((item) => item.trim()).filter(Boolean)
  const forwarded = [...hops].reverse().find((item) => !internalAddress(item)) ?? hops[hops.length - 1]
  return forwarded || incoming.get('x-real-ip')?.trim() || ''
}

async function send(path: string, init: RequestInit, token: string | undefined) {
  const requestHeaders = new Headers(init.headers)
  requestHeaders.set('Accept', 'application/json')
  if (token) requestHeaders.set('Authorization', `Bearer ${token}`)
  if (init.body && !requestHeaders.has('Content-Type')) requestHeaders.set('Content-Type', 'application/json')
  const address = await clientAddress()
  if (address) requestHeaders.set('X-Forwarded-For', address)
  return fetch(`${managerBase()}${path}`, { ...init, headers: requestHeaders, cache: 'no-store' })
}

async function parse<T>(upstream: Response): Promise<ManagerResult<T>> {
  const payload = await upstream.json().catch(() => null) as { code?: unknown; msg?: unknown; data?: T } | null
  const code = typeof payload?.code === 'number' ? payload.code : upstream.ok ? 0 : upstream.status
  const ok = upstream.ok && code === 0
  // manager-api 用 HTTP 200 加业务码 401 表示未登录，这里统一成 401。
  const unauthorized = upstream.status === 401 || code === 401
  return {
    ok,
    status: ok ? 200 : unauthorized ? 401 : upstream.ok ? 400 : upstream.status,
    code,
    message: typeof payload?.msg === 'string' ? payload.msg : '',
    data: ok ? ((payload?.data ?? null) as T | null) : null,
  }
}

export async function storeAppSession(tokens: AppTokens) {
  const store = await cookies()
  store.set(tokenCookie, tokens.accessToken, {
    httpOnly: true, sameSite: 'lax', secure: secureCookies(), path: '/', maxAge: tokens.refreshExpiresIn,
  })
  store.set(refreshCookie, tokens.refreshToken, {
    httpOnly: true, sameSite: 'lax', secure: secureCookies(), path: '/', maxAge: tokens.refreshExpiresIn,
  })
}

export async function clearSession() {
  const store = await cookies()
  store.delete(tokenCookie)
  store.delete(refreshCookie)
}

export async function currentToken() {
  return (await cookies()).get(tokenCookie)?.value
}

function validTokens(value: unknown): value is AppTokens {
  const tokens = value as Partial<AppTokens> | null
  return Boolean(tokens && typeof tokens.accessToken === 'string' && tokens.accessToken
    && typeof tokens.refreshToken === 'string' && tokens.refreshToken
    && typeof tokens.expiresIn === 'number' && typeof tokens.refreshExpiresIn === 'number')
}

/** 用刷新令牌换新的访问令牌。换不到时清掉会话，让用户重新登录。 */
async function refreshSession() {
  const refreshToken = (await cookies()).get(refreshCookie)?.value
  if (!refreshToken) return null
  const result = await parse<AppTokens>(await send('/app/v1/auth/refresh', {
    method: 'POST', body: JSON.stringify({ refreshToken }),
  }, undefined))
  if (!result.ok || !validTokens(result.data)) {
    await clearSession()
    return null
  }
  await storeAppSession(result.data)
  return result.data.accessToken
}

/**
 * 以当前登录身份请求 manager-api。访问令牌过期时自动用刷新令牌续期并重试一次，
 * 所以只要 30 天内用过，用户就不会被要求重新登录。
 */
export async function callManager<T = unknown>(path: string, init: RequestInit = {}): Promise<ManagerResult<T>> {
  const token = await currentToken()
  const first = await parse<T>(await send(path, init, token))
  if (first.status !== 401) return first
  const renewed = await refreshSession()
  if (!renewed) return first
  return parse<T>(await send(path, init, renewed))
}

/** 不带登录身份的请求，用于发验证码和登录。 */
export async function callManagerAnonymous<T = unknown>(path: string, init: RequestInit = {}) {
  return parse<T>(await send(path, init, undefined))
}

/** manager-api 用 HTTP 401 或业务码 401 表示未登录。看一眼副本，不消耗原响应的正文。 */
async function unauthorized(upstream: Response) {
  if (upstream.status === 401) return true
  if (!(upstream.headers.get('content-type') || '').includes('json')) return false
  const payload = await upstream.clone().json().catch(() => null) as { code?: unknown } | null
  return payload?.code === 401
}

/** 以当前登录身份请求 manager-api，原样拿回响应，用于音频这类不是 JSON 的内容。登录过期时续期并重试一次。 */
export async function fetchManager(path: string, init: RequestInit = { method: 'GET' }) {
  const first = await send(path, init, await currentToken())
  if (!(await unauthorized(first))) return first
  const renewed = await refreshSession()
  return renewed ? send(path, init, renewed) : first
}

/** 不带登录身份、原样拿回 manager-api 的响应，用于取图形验证码这类不是 JSON 的内容。 */
export async function fetchManagerAnonymous(path: string) {
  return send(path, { method: 'GET' }, undefined)
}

export function authCookieName() { return tokenCookie }

export { validTokens }
