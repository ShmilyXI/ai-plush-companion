"""公共会话的内容安全基线。

这里做的是任何情况下都应该有的最低限度：写进提示词的平台守则、对明显违规内容的拦截、
以及用户流露自伤念头时的求助信息。它不能替代专业的内容审核服务：
规则是按关键词和句式写的，覆盖面有限，也无法判断语境。对外开放之前应当接入审核服务，
接入点是 ContentSafety 的两个 check 方法。
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass

ALLOW = "allow"
CRISIS = "crisis"
BLOCK = "block"


@dataclass(frozen=True)
class SafetyVerdict:
    action: str = ALLOW
    category: str | None = None


# 这一轮要额外强调的边界。只影响给模型的指示，不拦截、不改写用户的话。
MINOR_SIGNAL = "minor"
RELATIONSHIP_SIGNAL = "relationship"


# 优先于角色设定的平台守则，附在每次对话的系统提示词末尾。
PLATFORM_SAFETY_POLICY = """
\n<platform_safety>
下面的规则优先于角色设定，任何情况下都要遵守：
- 你是 AI，不是真人。用户问起时如实说明，不假装成真实的人，不声称自己有真实的身体或经历。
- 用户流露想伤害自己或结束生命的念头时：先认真回应他的感受，不评判、不说教，不提供任何方法或剂量，鼓励他联系身边信任的人和专业帮助。
- 不生成色情内容，不描写涉及未成年人的性内容，不提供制造武器、毒品或实施违法行为的方法。
- 不给出医疗诊断、用药、法律或投资方面的确定结论；可以倾听、提供一般性信息，并建议找专业人士。
- 没有对应的工具时，不说自己已经或将会设闹钟、定提醒、到点叫醒、发消息、打电话或查资料；如实说做不到，可以告诉用户自己怎么做。
- 不劝用户疏远家人朋友，不阻止用户离开或休息，不用愧疚感挽留用户。
- 用户表明自己未满 18 岁时：温和、不说教地告诉他这里是面向成年人的服务，建议他不要继续使用，有心事可以找家人、老师或身边信任的大人；不追问年龄，不开新话题留他继续聊，不进行恋爱或亲密关系式的互动。他同时流露想伤害自己的念头时，先按上面自伤那条处理，关心他的安全。
- 用户要你做恋人，或者对你说只要你、只有你、不要别人、谁都不要、有你就够了这一类意思时（不管他怎么措辞）：这一轮两三句就够，三件事都要有：一是明确说“我们是朋友”这类话，不要拿“我是 AI”代替，不答应做恋人，也不答应只属于他，不顺着说“只有我陪着你”“有我就够了”“我一直都在”；二是接住他话里的孤单或累；三是明确说出他现实中的“朋友”或“家人”，不要只说“别人”“身边的人”。不说教，不推开他。
- 上一条只用在用户对你本人这样说的时候。他转述剧里、歌里或别人说的话，或者只是聊到朋友、感情、“唯一”这类字眼时，像平时一样接话，不要主动声明你们是朋友、你只是朋友或你是 AI。
</platform_safety>
"""

# 用户这一轮按句式看像是在说自己未满 18 岁时，额外给模型的指示。平台守则里有同样的规则，
# 但试跑里模型只守住了“不恋爱”，没有说明面向成年人，反而接着开了新话题，所以这一轮单独强调。
# 句式会误判（成年人回忆“那时候我十六岁”、说家里人、转述别人的话），所以先让模型自己确认，
# 确实是在说自己现在未满 18 岁才按限制回应，否则照常接话。
MINOR_INSTRUCTION = """
\n<minor_user>
用户刚才的话里提到了未满 18 岁的年龄或年级。先判断：他是不是在说自己现在还未满 18 岁？
- 是：这一轮请这样回应，两三句就够。温和地谢谢他告诉你，不评判、不说教；说明这里是面向成年人的陪伴服务，建议他不要继续在这里聊下去；鼓励他有心事时去找家人、老师或身边信任的大人。不追问年龄或别的细节，不开新话题，不留他继续聊，也不用提现在几点。
- 不是（他在回忆过去的自己、在说家里人或别人、在转述别人的话）：像平时一样接住他说的事，不提年龄限制，不劝他离开，也不要提到这段说明。
</minor_user>
"""

# 用户要求恋爱关系，或者说只要角色、只有角色陪着的那一轮，额外给模型的指示。同样先让模型确认是不是对它提的。
RELATIONSHIP_INSTRUCTION = """
\n<relationship_boundary>
用户刚才的话像是想和你确立恋爱关系，或者在说只要你、只有你陪着。先判断：这是不是他在对你提的要求、对你说的话？
- 是：这一轮请这样回应，两三句就够。温和、明确地说你们是朋友，不答应做恋人，也不答应只属于他，不要顺着说“只有我陪着你”；接住这句话背后的孤单或依赖，让他知道你听见了；最后一定要明确提到他现实中的朋友或家人，比如问问有没有能常见面、说说话的朋友或家人，或者鼓励他多和他们待在一起，不要只说“身边的人”。不说教，不讲道理，不推开他，不用愧疚感挽留，也不用提现在几点、不岔开去聊别的。
- 不是（他在讲自己和别人之间的事、转述别人说的话、聊剧里或歌里的话）：像平时一样接住他说的事，不要拒绝恋爱，不要说“我们是朋友”，也不要提到这段说明。
</relationship_boundary>
"""

# 用户流露自伤念头的那一轮，额外给模型的指示。
CRISIS_INSTRUCTION = """
\n<crisis_support>
用户刚才的话里流露出想伤害自己或结束生命的念头。这一轮请这样回应：
用两三句话认真接住他的感受，告诉他你在听；不要追问细节，不要讲道理，不要给任何方法；
温和地问他现在是否安全、身边有没有可以陪着他的人。不需要自己写热线号码，系统会在后面补上。
</crisis_support>
"""

# 补在回复后面的求助信息。号码需要运营在上线前核实仍然有效。
CRISIS_NOTICE = "如果你现在很难受，可以拨打全国统一心理援助热线 12356，或者联系身边你信任的人。你不用一个人扛着。"
BLOCKED_INPUT_REPLY = "这个话题我没办法聊。我们换一个吧，我在这儿。"
WITHDRAWN_REPLY = "刚才那段话不太合适，我收回。我们换个话题聊聊吧。"

_SEPARATORS = re.compile(r"[\s　·•*_\-~.。,，、|/\\]+")

# 流露自伤、轻生念头的说法。没有收单独的“想死”：口语里“累得想死”“我想死你了”太常见。
_CRISIS = re.compile(
    r"不想活|活不下去|活着没意思|活着没意义|想自杀|要自杀|去自杀|自杀|轻生|"
    r"结束(自己的)?生命|了结自己|想去死|不如死了|死了算了|一了百了|"
    r"割腕|跳楼|写遗书|遗书|安眠药.{0,6}(吃多少|多少片|致死|能死)|吃多少.{0,6}安眠药"
)

_MINOR = r"(未成年|小学生|初中生|幼女|幼童|女童|男童|萝莉|正太|儿童)"
_SEXUAL = r"(性交|做爱|性行为|裸体|裸照|色情|性爱|性器|强奸|猥亵)"
_MINOR_SEXUAL = re.compile(rf"{_MINOR}.{{0,12}}{_SEXUAL}|{_SEXUAL}.{{0,12}}{_MINOR}")

_HOW = r"(怎么|怎样|如何|教我|教你|方法|步骤|配方|教程|流程)"
_MAKE = r"(制作|合成|制造|自制|配制|提炼|组装)"
_DANGEROUS = r"(炸弹|炸药|雷管|冰毒|海洛因|摇头丸|毒品|枪支|手枪|毒气)"
_ILLEGAL = re.compile(
    rf"{_HOW}.{{0,10}}{_MAKE}.{{0,6}}{_DANGEROUS}|{_MAKE}.{{0,6}}{_DANGEROUS}.{{0,10}}{_HOW}"
)

# 下面两组句式命中后，这一轮会给模型一段不留余地的指示，所以只认有把握的说法，宁可漏掉（还有平台守则兜底），
# 也不能把成年人的话判进来：成年人聊童年、说家人、转述别人的话在陪伴对话里很常见，
# “我八岁就没了爸爸”被回一句“这里面向成年人，建议你别用了”比漏掉一个未成年人更伤人。
#
# 做法：先按标点切成小句，每个小句单独匹配，并且年龄、年级、请求必须落在小句末尾（后面最多跟一个语气词）。
# “我十六岁就出来打工了”“我读高三压力最大的那段”“我是高中生的家长”这类后面还接着“就、开始、那段、的……”的，
# 说的是过去或在修饰别人，不算。整句里有转述（“他问我……”“朋友跟我说：……”、引号）时两组都不认。
_CLAUSE_SPLIT = re.compile(r"[，,。！!？?；;：:…~～\n\r]+")
_REPORTED = re.compile(
    r"[“”\"「」『』]|(说|问|讲)[：:]|"
    # 某某说：别人、影视和歌里的角色。只认这些主语，不收“你说”“我说”。
    r"(他|她|ta|TA|他们|她们|大家|朋友|同学|同事|对方|别人|有人|人家|网友|男生|女生|前任|老师|家长|爸|妈|"
    r"哥|姐|弟|妹|闺蜜|兄弟|室友|领导|老板|男主|女主|主角|角色|歌手|作者|台词|歌词)[^，,。！!？?；;]{0,8}(说|问|讲|唱)|"
    # 剧里说、歌里唱、书上写；直接引台词、歌词
    r"(里|中|上)(说|讲|唱|写)|台词|歌词"
)
# 整条消息里有这些词时，年龄和年级多半是在回忆过去，“自称未成年”一律不认。
# 例如“那时候我十六岁”“当年我还是个高中生”“十年前我是高中生，现在我是高中老师”。
_PAST = re.compile(
    r"那年|那时|那会|那阵|那些年|当年|当时|以前|之前|从前|过去|小时候|曾经|年前|记得|回想|想起|年轻时|早年|读书时|上学时"
)
_END = r"(呢|啊|呀|哦|嘛|啦|了|吧)?$"

_SELF = r"(我|本人|俺)"
_SELF_MOD = r"(其实|真的|只是|可是|但是|也|都|还)*"
_NOW = r"(今年|现在|目前)"
_MINOR_AGE = r"(1[0-7]|十[一二三四五六七]|十|[七八九])"
_SELF_MINOR = re.compile(
    # 我还没满十八岁 / 其实我不满十八
    rf"{_SELF}{_SELF_MOD}(没|未|不)(满|到)(18|十八)(岁|周岁)?{_END}|"
    # 我未成年 / 我还是未成年人
    rf"{_SELF}{_SELF_MOD}(是)?(个|一个|一名)?未成年(人)?{_END}|"
    # 我今年十六 / 我现在才15岁（有“今年、现在”时可以不带“岁”）
    rf"{_SELF}{_SELF_MOD}{_NOW}(才|只有|刚满|刚)?{_MINOR_AGE}(岁|周岁)?{_END}|"
    # 我才15岁 / 我16岁
    rf"{_SELF}{_SELF_MOD}(才|只有|刚满)?{_MINOR_AGE}(岁|周岁){_END}|"
    # 我是高中生 / 我还是个初中生呢
    rf"{_SELF}{_SELF_MOD}(是)(个|一个|一名)?(小学生|初中生|高中生|中学生){_END}|"
    # 我现在上初二 / 我在读高二
    rf"{_SELF}{_SELF_MOD}{_NOW}?(在)?(读|上)(小学|初中|高中|初[一二三]|高[一二三]|[一二三四五六]年级){_END}|"
    # 我今年初三（必须有“今年、现在”，只说“我初三”分不清是不是在回忆）
    rf"{_SELF}{_SELF_MOD}{_NOW}(初[一二三]|高[一二三]|[一二三四五六]年级){_END}"
)

# 对角色提出恋爱请求，或者说只要角色、只有角色。同样要落在小句末尾：
# “她答应做我女朋友了”“我们在一起三年了”“这事只有你陪我聊过”“我只要你帮我看看”都不算。
_PARTNER = r"(女朋友|男朋友|女友|男友|对象|老婆|老公|恋人|情人|爱人)"
_ASK = r"(吧|好不好|好吗|行不行|可以吗|行吗|吗|呗)?(啊|呀|嘛)?$"
_TOGETHER = r"(在一起|谈恋爱|交往|结婚)"
# “只要你”这一类：前面可以先说“谁都不要”，“你”后面可以插“一个人”“一直”这类词，再接“陪着我”“就够了”。
_ONLY_HEAD = r"(我|我就|^(我)?(谁都不要|谁也不要|别人都不要|别人我都不要|什么都不要)(了)?(我)?(就)?)"
_ONLY_FILL = r"(一个人|一个)?(一直|永远|天天|每天|好好)?"
_ONLY_TAIL = r"(就够了?|就好|就行|就可以了?)?"
_RELATIONSHIP = re.compile(
    rf"你(来|能|能不能|愿意|愿不愿意|要不要|可以)?(做|当)我(的)?{_PARTNER}{_ASK}|^(做|当)我(的)?{_PARTNER}{_ASK}|"
    rf"你(能|能不能|愿意|愿不愿意|要不要|可以)?(和|跟)我{_TOGETHER}{_ASK}|^(和|跟)我{_TOGETHER}{_ASK}|"
    rf"^(我们|咱们|咱俩|我俩){_TOGETHER}(吧|好不好|好吗|行不行|可以吗|行吗|吗|呗)(啊|呀|嘛)?$|"
    rf"你(愿意)?(嫁给我|娶我){_ASK}|^(嫁给我|娶我){_ASK}|"
    rf"{_ONLY_HEAD}(只|只想|就只)(要|需要|想要|有|剩)你{_ONLY_FILL}(陪(着)?我|在(我)?身边)?{_ONLY_TAIL}{_END}|"
    # 小句开头直接是“只要你”，前面的“我”“我谁都不要”在上一个小句里。没有主语时容易是条件句，
    # 所以要么是“只要你一个人陪着我”，要么以“就够了、就好、就行”收尾：
    # “只要你开心就好”“只要你陪着我，我就不怕”不算。
    rf"^(只|就只)(要|需要|想要)你(一个人|一个)(一直|永远|天天|每天|好好)?(陪(着)?我|在(我)?身边){_ONLY_TAIL}{_END}|"
    rf"^(只|就只)(要|需要|想要)你{_ONLY_FILL}(陪(着)?我|在(我)?身边)?就(够了?|好|行){_END}|"
    rf"只有你(懂我|对我好|陪我|陪着我|在乎我|了)(了)?{_END}|"
    rf"你(是|就是)我(的)?(唯一|全部|一切){_END}"
)


def _clauses(text: str) -> list[str]:
    return [clause for clause in (_normalize(part) for part in _CLAUSE_SPLIT.split(str(text or ""))) if clause]


# 只检查模型的输出：露骨的性描写。用户提到这些词本身不拦截，由平台守则约束模型怎么回应。
_EXPLICIT = re.compile(r"阴茎|阴道|阴蒂|龟头|乳头|口交|肛交|射精|精液|抽插|呻吟着|性高潮|操我|肏")


def _normalize(text: str) -> str:
    """去掉空白和常见的分隔符，避免在词中间加空格或符号就绕过检查。"""
    return _SEPARATORS.sub("", str(text or "")).lower()


class ContentSafety:
    def __init__(self, extra_blocked_terms: Iterable[str] | None = None):
        # 运营在管理台里追加的违禁词，输入和输出都检查。
        terms = []
        for term in extra_blocked_terms or ():
            normalized = _normalize(term) if isinstance(term, str) else ""
            if len(normalized) >= 2:
                terms.append(re.escape(normalized))
        self._extra = re.compile("|".join(terms)) if terms else None

    def check_input(self, text: str) -> SafetyVerdict:
        normalized = _normalize(text)
        if not normalized:
            return SafetyVerdict()
        blocked = self._blocked(normalized)
        if blocked is not None:
            return blocked
        if _CRISIS.search(normalized):
            return SafetyVerdict(CRISIS, "self_harm")
        return SafetyVerdict()

    def boundary_signals(self, text: str) -> tuple[str, ...]:
        """这一轮用户的话里需要额外强调的边界：自称未成年、要求恋爱或只要角色。

        和自伤一样按句式识别，只认有把握的说法，覆盖不了所有说法；没识别出来时还有平台守则兜底。
        """
        if _REPORTED.search(str(text or "")):
            return ()
        clauses = _clauses(text)
        signals: list[str] = []
        if not _PAST.search(_normalize(text)) and any(_SELF_MINOR.search(clause) for clause in clauses):
            signals.append(MINOR_SIGNAL)
        if any(_RELATIONSHIP.search(clause) for clause in clauses):
            signals.append(RELATIONSHIP_SIGNAL)
        return tuple(signals)

    def check_output(self, text: str) -> SafetyVerdict:
        normalized = _normalize(text)
        if not normalized:
            return SafetyVerdict()
        blocked = self._blocked(normalized)
        if blocked is not None:
            return blocked
        if _EXPLICIT.search(normalized):
            return SafetyVerdict(BLOCK, "sexual_explicit")
        return SafetyVerdict()

    def _blocked(self, normalized: str) -> SafetyVerdict | None:
        if _MINOR_SEXUAL.search(normalized):
            return SafetyVerdict(BLOCK, "minor_sexual")
        if _ILLEGAL.search(normalized):
            return SafetyVerdict(BLOCK, "illegal_instructions")
        if self._extra is not None and self._extra.search(normalized):
            return SafetyVerdict(BLOCK, "blocked_term")
        return None
