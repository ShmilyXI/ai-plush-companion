/**
 * 登录、注册页的输入在提交前怎么整理。
 *
 * 手机输入法常在末尾多带一个空格，中文输入法下打出来的字母和数字可能是全角的（Ａ、１），
 * 从通讯录或短信自动填进来的手机号里可能夹着不换行空格和看不见的方向控制符。
 * 这些都不是用户想输入的内容，带着它们去核对就会莫名其妙地“输错了”。
 * 密码不经过这里：密码里的空格和全角字符可能是用户故意设的。
 */

/** 看不见的格式字符：零宽空格、方向控制符、字节序标记等。 */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g

/** 全角字母、数字和全角空格折成半角，去掉看不见的字符。 */
function fold(value: string) {
  return value.normalize('NFKC').replace(INVISIBLE, '')
}

/** 手机号：去掉中间的空格、短横线和看不见的字符。 */
export function cleanPhone(value: string) {
  return fold(value).replace(/[\s-]/g, '')
}

/** 图形验证码：去掉首尾空格，全角折成半角。图片里的字符本身没有空格。 */
export function cleanCaptcha(value: string) {
  return fold(value).trim()
}

/** 短信验证码：只留数字。全角数字先折成半角，否则会被当成不是数字直接丢掉。 */
export function cleanSmsCode(value: string) {
  return fold(value).replace(/\D/g, '')
}

/** 邀请码：去掉首尾空格，全角折成半角。大小写由服务端统一。 */
export function cleanInviteCode(value: string) {
  return fold(value).trim()
}
