/** 协议页的运营信息。运营方补齐后只改这里，页面会自动显示。 */
export const LEGAL_CONFIG = {
  operatorName: '深圳市谪星数智科技有限责任公司',
  contactEmail: 'zx@zhexingai.cn',
} as const

export const LEGAL_PLACEHOLDER = '待运营主体补充'

export const operatorName = LEGAL_CONFIG.operatorName.trim() || LEGAL_PLACEHOLDER
export const contactEmail = LEGAL_CONFIG.contactEmail.trim() || LEGAL_PLACEHOLDER

export const llmProviderNote = '大模型：DeepSeek，用于生成回复和提炼记忆。'
export const providerList = [
  '短信：阿里云短信服务，用于发送登录验证码。',
  '语音合成：火山引擎豆包语音 SeedTTS 2.0，用于把角色回复合成为语音。',
  llmProviderNote,
] as const
