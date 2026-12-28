import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPanel from './LoginPanel'

// 记下上报了哪些事件，不真的发出去。
const tracked = vi.hoisted(() => [] as Array<{ name: string; props?: Record<string, unknown> }>)
vi.mock('../lib/track', () => ({ track: (name: string, props?: Record<string, unknown>) => { tracked.push(props ? { name, props } : { name }) } }))
const trackedNames = () => tracked.map((item) => item.name)

// 密码加密要先取服务端公钥，这里换成一眼能看出来的假密文。
vi.mock('../lib/password', async (original) => ({
  ...await original<typeof import('../lib/password')>(),
  encryptPassword: vi.fn(async (password: string) => `enc:${password}`),
}))

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

function bodyOf(call: unknown[]) {
  return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>
}

describe('LoginPanel', () => {
  const onSignedIn = vi.fn()

  beforeEach(() => {
    onSignedIn.mockReset()
    tracked.length = 0
  })

  /** 填好手机号和验证码，勾上同意。 */
  function fillPhoneAndCode() {
    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('checkbox'))
  }

  it('opens on sign-up with the invite code from the link filled in', () => {
    vi.stubGlobal('fetch', vi.fn())
    render(<LoginPanel onSignedIn={onSignedIn} initialInviteCode="INVITE88" />)

    expect(screen.getByRole('tab', { name: '注册' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('textbox', { name: '邀请码' })).toHaveValue('INVITE88')
    expect(tracked).toEqual([{ name: 'login_page_viewed', props: { invite: true } }])
  })

  it('opens on sign-in when the link carries no invite code', () => {
    vi.stubGlobal('fetch', vi.fn())
    render(<LoginPanel onSignedIn={onSignedIn} />)

    expect(screen.getByRole('tab', { name: '登录' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('textbox', { name: '邀请码' })).not.toBeInTheDocument()
    expect(tracked).toEqual([{ name: 'login_page_viewed' }])
  })

  it('reports a sent code, a wrong captcha and a code sign-in as separate funnel steps', async () => {
    let captchaRight = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== '/api/auth/sms-code') return json({ data: { ok: true } })
      return captchaRight ? json({ data: { sent: true } }) : json({ error: '图形验证码错误', code: 10067 }, 400)
    }))
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))
    fireEvent.change(screen.getByRole('textbox', { name: '图片里的字符' }), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }))
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('图形验证码错误')
    captchaRight = true
    fireEvent.change(screen.getByRole('textbox', { name: '图片里的字符' }), { target: { value: 'aB3dE' } })
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }))
    expect(await screen.findByRole('status')).toHaveTextContent('验证码已发送')

    fillPhoneAndCode()
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))

    expect(tracked).toEqual([
      { name: 'login_page_viewed' },
      { name: 'captcha_failed' },
      { name: 'sms_requested' },
      { name: 'sms_verified', props: { flow: 'login' } },
    ])
  })

  it('reports a password sign-in on its own and not as a verified code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ data: { ok: true } })))
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.click(screen.getByRole('button', { name: '用密码登录' }))
    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Abc12345' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))

    expect(trackedNames()).toEqual(['login_page_viewed', 'password_login_succeeded'])
  })

  it('reports the code verified on the sign-in page, the move to sign-up, a failed and then a successful sign-up', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: '手机号码未注册', code: 10071 }, 400))
      .mockResolvedValueOnce(json({ error: '邀请码无效', code: 10211 }, 400))
      .mockResolvedValueOnce(json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fillPhoneAndCode()
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    expect(await screen.findByRole('status')).toHaveTextContent('这个手机号还没有注册')
    expect(tracked.slice(1)).toEqual([
      { name: 'sms_verified', props: { flow: 'login_unregistered' } },
      { name: 'registration_started_from_sms' },
    ])

    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Abc12345' } })
    fireEvent.change(screen.getByRole('textbox', { name: '邀请码' }), { target: { value: 'WRONG123' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('邀请码无效')
    expect(tracked.at(-1)).toEqual({ name: 'registration_failed', props: { reason_code: '10211' } })

    fireEvent.change(screen.getByRole('textbox', { name: '邀请码' }), { target: { value: 'RIGHT123' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
    expect(tracked.slice(-2)).toEqual([
      { name: 'sms_verified', props: { flow: 'register' } },
      { name: 'registration_succeeded' },
    ])
    // 事件里不带手机号、验证码、密码或邀请码。
    expect(JSON.stringify(tracked)).not.toMatch(/13800138000|123456|Abc12345|RIGHT123|WRONG123/)
  })

  it('reports a successful sign-up straight from an invite link', async () => {
    const fetchMock = vi.fn(async () => json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} initialInviteCode="INVITE88" />)

    fillPhoneAndCode()
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Abc12345' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))

    expect(bodyOf(fetchMock.mock.calls[0] as unknown[])).toMatchObject({ inviteCode: 'INVITE88' })
    expect(trackedNames()).toEqual(['login_page_viewed', 'sms_verified', 'registration_succeeded'])
  })

  it('rejects a malformed phone number without calling the server', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))

    expect(screen.getByRole('alert')).toHaveTextContent('请输入正确的手机号')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('opens the image captcha in a popup, and sends nothing until it is filled in', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    // 页面上平时没有图形验证码，点了“获取验证码”才弹出来。
    expect(screen.queryByRole('dialog', { name: '图形验证码' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))
    const dialog = screen.getByRole('dialog', { name: '图形验证码' })

    fireEvent.click(within(dialog).getByRole('button', { name: '发送验证码' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('请输入图片里的字符')
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps the popup open with a new picture after a wrong captcha, and tapping the picture changes it too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: '图形验证码错误', code: 10067 }, 400)))
    render(<LoginPanel onSignedIn={onSignedIn} />)
    const captchaImage = () => document.querySelector('.captcha-image img')?.getAttribute('src')

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))
    const dialog = screen.getByRole('dialog', { name: '图形验证码' })
    const first = captchaImage()
    fireEvent.change(within(dialog).getByRole('textbox', { name: '图片里的字符' }), { target: { value: 'wrong' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '发送验证码' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('图形验证码错误')
    const second = captchaImage()
    expect(second).not.toBe(first)
    expect(within(dialog).getByRole('textbox', { name: '图片里的字符' })).toHaveValue('')
    fireEvent.click(within(dialog).getByRole('button', { name: '换一张图形验证码' }))
    expect(captchaImage()).not.toBe(second)
  })

  it('closes the popup and explains in the form when sending fails for another reason', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: '验证码发送太频繁，请稍后再试', code: 500 }, 400)))
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))
    fireEvent.change(screen.getByRole('textbox', { name: '图片里的字符' }), { target: { value: 'aB3dE' } })
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent('验证码发送太频繁')
  })

  it('sends a code, starts the resend countdown and signs in', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input) === '/api/auth/sms-code'
      ? json({ data: { sent: true } })
      : json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '138 0013 8000' } })
    fireEvent.click(screen.getByRole('button', { name: '获取验证码' }))
    const image = document.querySelector('.captcha-image img')?.getAttribute('src')
    // 手机输入法在末尾带了个空格，中文输入法下第一个字母是全角的：都整理掉再交给服务端。
    fireEvent.change(screen.getByRole('textbox', { name: '图片里的字符' }), { target: { value: ' ａB3dE ' } })
    fireEvent.click(screen.getByRole('button', { name: '发送验证码' }))

    expect(await screen.findByRole('status')).toHaveTextContent('验证码已发送')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /秒后重发/ })).toBeDisabled()
    const sent = bodyOf(fetchMock.mock.calls[0])
    // 手机号中间的空格也去掉，和登录时交的一样。
    expect(sent).toMatchObject({ phone: '13800138000', captcha: 'aB3dE' })
    // 图片地址里的编号和交回去核对的是同一个。
    expect(image).toBe(`/api/auth/captcha?id=${String(sent.captchaId)}`)

    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '１2a34 56' } })
    expect(screen.getByRole('textbox', { name: '验证码' })).toHaveValue('123456')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/login')
    expect(bodyOf(fetchMock.mock.calls[1])).toEqual({ phone: '13800138000', code: '123456', consentVersion: '2026-12-28' })
  })

  it('takes an unregistered phone to sign-up with its number and code, and registers it with a password and invite', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: '手机号码未注册', code: 10071 }, 400))
      .mockResolvedValueOnce(json({ error: '新手机号注册需要填写邀请码', code: 10210 }, 400))
      .mockResolvedValueOnce(json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    // 转到注册，手机号和验证码都还在，只差密码。
    expect(await screen.findByRole('status')).toHaveTextContent('这个手机号还没有注册')
    expect(screen.getByRole('tab', { name: '注册' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('textbox', { name: '手机号' })).toHaveValue('13800138000')
    expect(screen.getByRole('textbox', { name: '验证码' })).toHaveValue('123456')
    await waitFor(() => expect(screen.getByLabelText('设置密码')).toHaveFocus())

    // 密码太简单，不提交。
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'abcdefgh' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    expect(screen.getByRole('alert')).toHaveTextContent('密码需要8 到 32 位')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 没填邀请码：服务端要邀请码，验证码不作废，补上就能再注册。
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Abc12345' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('新手机号注册需要填写邀请码')
    const invite = screen.getByRole('textbox', { name: '邀请码' })
    expect(invite).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(invite, { target: { value: ' abcd2345 ' } })
    fireEvent.click(screen.getByRole('button', { name: '注册' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[2][0]).toBe('/api/auth/register')
    expect(bodyOf(fetchMock.mock.calls[2])).toEqual({
      phone: '13800138000', code: '123456', password: 'enc:Abc12345', inviteCode: 'abcd2345', consentVersion: '2026-12-28',
    })
  })

  it('signs in with a password, and offers the code way back when the password is forgotten', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.click(screen.getByRole('button', { name: '用密码登录' }))
    expect(screen.queryByRole('textbox', { name: '验证码' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Abc12345' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/login-password')
    expect(bodyOf(fetchMock.mock.calls[0])).toEqual({ phone: '13800138000', password: 'enc:Abc12345', consentVersion: '2026-12-28' })

    fireEvent.click(screen.getByRole('button', { name: '忘记密码？用验证码登录' }))
    expect(screen.getByRole('textbox', { name: '验证码' })).toBeInTheDocument()
  })

  it('sends a phone that is already registered back to sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: '手机号码已注册', code: 10070 }, 400)))
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.click(screen.getByRole('tab', { name: '注册' }))
    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('设置密码'), { target: { value: 'Abc12345' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '注册' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已经注册过了')
    expect(screen.getByRole('tab', { name: '登录' })).toHaveAttribute('aria-selected', 'true')
  })

  it('does not sign in until the age and terms box is ticked', async () => {
    const fetchMock = vi.fn(async () => json({ data: { ok: true } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    expect(screen.getByRole('alert')).toHaveTextContent('请先确认已满 18 周岁')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: '《用户协议》' })).toHaveAttribute('href', '/terms')
    expect(screen.getByRole('link', { name: '《隐私政策》' })).toHaveAttribute('href', '/privacy')

    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1))
  })

  it('shows the server message when the code is wrong', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: '手机验证码错误', code: 10075 }, 400)))
    render(<LoginPanel onSignedIn={onSignedIn} />)

    fireEvent.change(screen.getByRole('textbox', { name: '手机号' }), { target: { value: '13800138000' } })
    fireEvent.change(screen.getByRole('textbox', { name: '验证码' }), { target: { value: '000000' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('手机验证码错误')
    expect(onSignedIn).not.toHaveBeenCalled()
  })
})
