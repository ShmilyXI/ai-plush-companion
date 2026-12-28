import { describe, expect, it } from 'vitest'
import { cleanCaptcha, cleanInviteCode, cleanPhone, cleanSmsCode } from './authInput'

describe('auth input', () => {
  it('drops the space a phone keyboard leaves before or after the image captcha', () => {
    expect(cleanCaptcha('ab3kx ')).toBe('ab3kx')
    expect(cleanCaptcha('  ab3kx')).toBe('ab3kx')
    expect(cleanCaptcha('ab3kx\u3000')).toBe('ab3kx')
    expect(cleanCaptcha('ab3kx\u00A0')).toBe('ab3kx')
  })

  it('folds full-width letters and digits typed with a Chinese keyboard', () => {
    expect(cleanCaptcha('ＡＢ３ｋｘ')).toBe('AB3kx')
    expect(cleanSmsCode('１２３４５６')).toBe('123456')
    expect(cleanInviteCode(' ＴＲＩＡＬ０１ ')).toBe('TRIAL01')
  })

  it('takes spaces, dashes and invisible marks out of a phone number filled in from contacts', () => {
    expect(cleanPhone('138 0000 0000')).toBe('13800000000')
    expect(cleanPhone('138-0000-0000 ')).toBe('13800000000')
    expect(cleanPhone('\u202A+86\u00A0138\u00A00000\u00A00000\u202C')).toBe('+8613800000000')
  })

  it('keeps only the digits of a text message code', () => {
    expect(cleanSmsCode(' 123 456 ')).toBe('123456')
    expect(cleanSmsCode('')).toBe('')
  })
})
