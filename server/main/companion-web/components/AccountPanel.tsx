'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Eye, EyeOff, UserRound } from 'lucide-react'
import { THEMES, applyTheme, readTheme, type Theme } from '../lib/theme'
import { readProactive, saveProactive } from '../lib/companionMode'
import { PASSWORD_RULE, encryptPassword, passwordProblem } from '../lib/password'
import { daysTogether, loadProfile, planLine, type ProfileSummary } from '../lib/profile'
import { avatarFromFile } from '../lib/avatarImage'
import { cleanSmsCode } from '../lib/authInput'

/** 昵称最多几个字，一个表情算一个字。和 manager-api 的检查一致。 */
const NICKNAME_MAX = 20

interface AccountPanelProps {
  /** 用户现在有几个角色，和套餐上限一起显示。 */
  roleCount: number
  /** 手机号登录的账号才有退出登录和注销。从管理台过来的会话由管理台管登录，这两项不显示。 */
  account?: boolean
  onClose: () => void
  onSignOut: () => void
  /** 账号已经注销，回到登录页。 */
  onAccountDeleted: () => void
}

async function call(path: string, method: string, body?: Record<string, unknown>) {
  const response = await fetch(path, {
    method, cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({})) as { error?: string }
  return { ok: response.ok, error: payload.error || '' }
}

/**
 * 个人中心：自己的账号和套餐、对整个应用的偏好、协议、退出登录和注销。
 * 某个角色的东西（名字、声音、记得的事、对话记录）都在角色设置里，不放在这里。
 */
export default function AccountPanel({ roleCount, account = true, onClose, onSignOut, onAccountDeleted }: AccountPanelProps) {
  // 改密码分两步：password 是验证手机号，password-new 是设新密码。profile 是改昵称和头像。
  const [view, setView] = useState<'menu' | 'delete' | 'password' | 'password-new' | 'profile'>('menu')
  // 编辑资料时还没保存的昵称和头像。头像是空字符串表示移除。
  const [nicknameDraft, setNicknameDraft] = useState('')
  const [avatarDraft, setAvatarDraft] = useState('')
  const avatarInput = useRef<HTMLInputElement>(null)
  const [newPassword, setNewPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [profile, setProfile] = useState<ProfileSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [code, setCode] = useState('')
  // 发过验证码后按钮倒数 60 秒，期间不能重发。
  const [cooldown, setCooldown] = useState(0)
  const [theme, setTheme] = useState<Theme>('auto')
  const [proactive, setProactive] = useState(true)
  useEffect(() => { setTheme(readTheme()); setProactive(readProactive()) }, [])
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])
  useEffect(() => {
    let active = true
    void loadProfile().then((loaded) => { if (active) setProfile(loaded) })
    return () => { active = false }
  }, [])

  function close() {
    if (!busy) onClose()
  }

  /** 左上角的返回：在子页面里回到设置的首页，在首页就离开设置。 */
  function back() {
    if (busy) return
    if (view === 'menu') onClose()
    else open('menu')
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  function open(next: 'menu' | 'delete' | 'password' | 'profile') {
    setView(next); setError(''); setNotice(''); setCode(''); setNewPassword(''); setShowPassword(false)
    if (next === 'profile') { setNicknameDraft(profile?.nickname ?? ''); setAvatarDraft(profile?.avatar ?? '') }
  }

  /** 选了图片：在浏览器里裁成正方形、缩小，先显示出来，点保存才上传。 */
  async function pickAvatar(file: File | undefined) {
    if (!file) return
    setError('')
    try { setAvatarDraft(await avatarFromFile(file)) } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : '这张图片用不了，换一张试试')
    }
  }

  /** 只把改了的项发给服务端。 */
  async function saveProfile() {
    const nickname = nicknameDraft.trim()
    if ([...nickname].length > NICKNAME_MAX) { setError(`昵称最多 ${NICKNAME_MAX} 个字`); return }
    const changes: Record<string, string> = {}
    if (nickname !== (profile?.nickname ?? '')) changes.nickname = nickname
    if (avatarDraft !== (profile?.avatar ?? '')) changes.avatar = avatarDraft
    if (!Object.keys(changes).length) { open('menu'); return }
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/account/profile', {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
      })
      const payload = await response.json().catch(() => ({})) as { data?: { nickname?: string; avatar?: string }; error?: string }
      if (!response.ok) { setError(payload.error || '资料保存失败，请重试'); return }
      const saved = { nickname: payload.data?.nickname ?? '', avatar: payload.data?.avatar ?? '' }
      setProfile((current) => current ? { ...current, ...saved, label: saved.nickname || current.account } : current)
      open('menu')
      setNotice('资料已保存')
    } catch { setError('网络异常，请稍后重试') } finally { setBusy(false) }
  }

  async function sendCode() {
    setBusy(true); setError('')
    try {
      const result = await call('/api/account/sms-code', 'POST')
      if (!result.ok) { setError(result.error || '验证码发送失败'); return }
      setCooldown(60)
    } catch { setError('网络异常，请稍后重试') } finally { setBusy(false) }
  }

  async function deleteAccount() {
    if (!/^\d{4,8}$/.test(code.trim())) { setError('请输入短信里的验证码'); return }
    setBusy(true); setError('')
    try {
      const result = await call('/api/account/delete', 'POST', { code: code.trim() })
      if (!result.ok) { setError(result.error || '注销失败，请重试'); return }
      onAccountDeleted()
    } catch { setError('网络异常，请稍后重试') } finally { setBusy(false) }
  }

  /** 改密码第一步：验证码对了才进入设新密码的页面。验证码留着，保存时还要用。 */
  async function verifyPhone() {
    if (!/^\d{4,8}$/.test(code.trim())) { setError('请输入短信里的验证码'); return }
    setBusy(true); setError('')
    try {
      const result = await call('/api/account/verify-code', 'POST', { code: code.trim() })
      if (!result.ok) { setError(result.error || '验证码不对，请再试一次'); return }
      setView('password-new'); setNewPassword(''); setShowPassword(false); setNotice('')
    } catch { setError('网络异常，请稍后重试') } finally { setBusy(false) }
  }

  async function savePassword() {
    const problem = passwordProblem(newPassword)
    if (problem) { setError(problem); return }
    setBusy(true); setError('')
    try {
      const result = await call('/api/account/password', 'POST', { code: code.trim(), password: await encryptPassword(newPassword) })
      if (!result.ok) { setError(result.error || '密码设置失败，请重试'); return }
      const hadPassword = Boolean(profile?.hasPassword)
      open('menu')
      setNotice(hadPassword ? '密码已修改，下次用新密码登录' : '密码已设置，下次可以用手机号和密码登录')
      setProfile((current) => current ? { ...current, hasPassword: true } : current)
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : '网络异常，请稍后重试')
    } finally { setBusy(false) }
  }

  /** 验证码输入框，右边是“获取验证码”，和登录页一样。 */
  function codeField(label: string, onEnter?: () => void) {
    return <label className="field">短信验证码
      <span className="field-row">
        <input
          type="text" inputMode="numeric" autoComplete="one-time-code" placeholder="6 位验证码" maxLength={8}
          value={code} onChange={(event) => setCode(cleanSmsCode(event.target.value))} aria-label={label}
          onKeyDown={(event) => { if (event.key === 'Enter' && onEnter) onEnter() }}
        />
        <button type="button" className="button" onClick={() => void sendCode()} disabled={busy || cooldown > 0}>
          {cooldown > 0 ? `${cooldown} 秒后重发` : '获取验证码'}
        </button>
      </span>
    </label>
  }

  const together = daysTogether(profile?.since ?? null)
  const passwordTitle = profile?.hasPassword ? '修改密码' : '设置密码'
  return <main className="editor-page settings-page" aria-label="个人中心">
    <div className="ambient" aria-hidden="true" />
    <header className="editor-bar">
      <button type="button" className="glass-button" onClick={back} disabled={busy} aria-label="返回"><ArrowLeft size={22} /></button>
      <h1>{view === 'menu' ? '个人中心' : view === 'profile' ? '编辑资料' : view === 'password' ? '验证手机号' : view === 'password-new' ? (profile?.hasPassword ? '设置新密码' : '设置密码') : '注销账号'}</h1>
    </header>
    <div className="editor-body"><div className="settings-column">
      {notice && <div className="notice-banner" role="status">{notice}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}

      {view === 'menu' && <>
        {/* 手机号登录的账号点这张卡片改昵称和头像；从管理台过来的会话没有这一项。 */}
        {(() => {
          const content = <>
            <span className="profile-avatar" aria-hidden="true">{profile?.avatar ? <img src={profile.avatar} alt="" /> : <UserRound size={26} />}</span>
            <span className="profile-text">
              <span className="profile-name">{profile?.label ?? '我的账号'}</span>
              <span className="profile-meta">{[planLine(profile, roleCount), together ? `已陪伴 ${together} 天` : ''].filter(Boolean).join(' · ')}</span>
            </span>
          </>
          return account
            // 资料读到之前不能编辑：否则草稿是空的，资料随后到了再保存，会把现在的昵称和头像当成被清空发出去。
            ? <button type="button" className="sheet-group profile-card" aria-label="编辑资料" disabled={!profile} aria-busy={!profile} onClick={() => open('profile')}>{content}<ChevronRight className="profile-go" size={20} aria-hidden="true" /></button>
            : <div className="sheet-group profile-card" aria-label="我的账号">{content}</div>
        })()}
        {account && <div className="sheet-group">
          <p className="sheet-group-title">账号安全</p>
          <div className="sheet-list">
            <button type="button" className="sheet-item" onClick={() => open('password')}>
              <span>{passwordTitle}</span>
              <small>{profile?.hasPassword ? '用发到手机上的验证码确认后换一个新密码' : '设置后可以用手机号和密码登录'}</small>
            </button>
          </div>
        </div>}
        <div className="sheet-group">
          <p className="sheet-group-title">外观</p>
          <div className="choice-row" role="radiogroup" aria-label="主题">
            {THEMES.map((item) => <button
              key={item.key} type="button" role="radio" aria-checked={theme === item.key} className="choice"
              onClick={() => { setTheme(item.key); applyTheme(item.key) }}
            >{item.label}</button>)}
          </div>
        </div>
        <div className="sheet-group">
          <p className="sheet-group-title">通话</p>
          <div className="sheet-list">
            <button
              type="button" role="switch" aria-checked={proactive} className="sheet-item sheet-switch"
              onClick={() => { const next = !proactive; setProactive(next); saveProactive(next) }}
            >
              <span>主动找话题</span>
              <small>通话时你一阵子没说话，它会自己找个话题。没有合适的话题时它会安静陪着。</small>
              <i aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="sheet-group">
          <p className="sheet-group-title">关于</p>
          <div className="sheet-list">
            <a className="sheet-item" href="/privacy" target="_blank" rel="noreferrer"><span>隐私政策</span><small>我们保存什么、怎么用</small></a>
            <a className="sheet-item" href="/terms" target="_blank" rel="noreferrer"><span>用户协议</span></a>
          </div>
        </div>
        {account && <div className="sheet-group">
          <div className="sheet-list">
            <button type="button" className="sheet-item" onClick={onSignOut}><span>退出登录</span></button>
            <button type="button" className="sheet-item danger" onClick={() => open('delete')}>
              <span>注销账号</span><small>删除账号和所有数据，不可恢复</small>
            </button>
          </div>
        </div>}
      </>}

      {view === 'profile' && <div className="sheet-body profile-edit">
        <div className="avatar-edit">
          <span className="profile-avatar large">{avatarDraft ? <img src={avatarDraft} alt="头像预览" /> : <UserRound size={40} aria-hidden="true" />}</span>
          <span className="avatar-actions">
            <button type="button" className="button" onClick={() => avatarInput.current?.click()} disabled={busy}>{avatarDraft ? '更换头像' : '上传头像'}</button>
            {avatarDraft && <button type="button" className="button" onClick={() => setAvatarDraft('')} disabled={busy}>移除头像</button>}
          </span>
          <input
            ref={avatarInput} type="file" accept="image/*" hidden aria-label="选择头像图片"
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void pickAvatar(file) }}
          />
        </div>
        <label className="field">昵称
          <input
            type="text" autoComplete="nickname" placeholder={profile?.account && profile.account !== '我的账号' ? profile.account : '给自己起个名字'}
            value={nicknameDraft} onChange={(event) => setNicknameDraft(event.target.value)} aria-label="昵称"
            aria-invalid={[...nicknameDraft.trim()].length > NICKNAME_MAX}
            onKeyDown={(event) => { if (event.key === 'Enter') void saveProfile() }}
          />
          <small className="field-note">{[...nicknameDraft.trim()].length}/{NICKNAME_MAX} · 不填就显示手机号</small>
        </label>
        <button type="button" className="button primary" onClick={() => void saveProfile()} disabled={busy}>{busy ? '正在保存' : '保存'}</button>
      </div>}

      {view === 'password' && <div className="sheet-body">
        <p>为了确认是你本人，先验证手机号。验证码会发到{profile?.account && profile.account !== '我的账号' ? ` ${profile.account} ` : '你的手机号'}上。</p>
        {codeField('密码验证码', () => void verifyPhone())}
        <button type="button" className="button primary" onClick={() => void verifyPhone()} disabled={busy}>{busy ? '正在验证' : '下一步'}</button>
      </div>}

      {view === 'password-new' && <div className="sheet-body">
        <p>手机号已验证。{profile?.hasPassword ? '设置一个新密码，旧密码会失效。' : '设置一个密码，以后可以用手机号和密码登录。'}</p>
        <label className="field">新密码
          <span className="password-box">
            <input
              type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder={PASSWORD_RULE} maxLength={32} autoFocus
              value={newPassword} onChange={(event) => setNewPassword(event.target.value)} aria-label="新密码"
              onKeyDown={(event) => { if (event.key === 'Enter') void savePassword() }}
            />
            <button type="button" className="password-eye" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span>
        </label>
        <button type="button" className="button primary" onClick={() => void savePassword()} disabled={busy}>{busy ? '正在保存' : '保存密码'}</button>
      </div>}

      {view === 'delete' && <div className="sheet-body">
        <p>注销后，你的账号、角色和全部对话记录都会被删除，无法恢复。只含数量、不含内容的统计记录会保留，但不再对应到你。</p>
        {codeField('注销验证码')}
        <button type="button" className="button danger" onClick={() => void deleteAccount()} disabled={busy}>{busy ? '正在注销' : '确认注销账号'}</button>
      </div>}
    </div></div>
  </main>
}
