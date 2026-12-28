import { describe, expect, it } from 'vitest'
import { contactEmail, LEGAL_PLACEHOLDER, llmProviderNote, operatorName, providerList } from './legal-config'

describe('legal config', () => {
  it('shows the operator and contact email instead of the placeholder', () => {
    expect(operatorName).toBe('深圳市谪星数智科技有限责任公司')
    expect(contactEmail).toBe('zx@zhexingai.cn')
    expect(operatorName).not.toBe(LEGAL_PLACEHOLDER)
    expect(contactEmail).not.toBe(LEGAL_PLACEHOLDER)
  })

  it('names DeepSeek as the model provider without anything left to confirm', () => {
    expect(llmProviderNote).toContain('DeepSeek')
    expect(llmProviderNote).not.toMatch(/待确认|待补充|Mowa/)
    expect(providerList).toContain(llmProviderNote)
  })
})
