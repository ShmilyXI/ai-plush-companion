import asyncio
import time

import pytest

from core.public_conversation.protocol import RuntimeTokenClaims, TextTurnInput
from core.public_conversation.safety import PLATFORM_SAFETY_POLICY
from core.public_conversation.session import (
    MEMORY_EXTRACTION_PROMPT,
    RECALL_FIDELITY_NOTE,
    PublicConversationSession,
    memory_extraction_dialogue,
    parse_memory_items,
)


class RecordingLlm:
    """回复固定的一句话；被要求提炼记忆时返回一段 JSON。记下每次收到的对话，用来检查提示词。"""

    def __init__(self, extraction='["用户养了一只叫年糕的猫"]'):
        self.extraction = extraction
        self.dialogues = []

    def response(self, _session_id, dialogue):
        self.dialogues.append(dialogue)
        if "只输出一个 JSON 数组" in dialogue[0]["content"]:
            return iter([self.extraction])
        return iter(["年糕这名字真可爱。"])


def session_with(llm, writer=None, config=None):
    now = int(time.time())
    return PublicConversationSession(
        RuntimeTokenClaims("conversation-memory", "user-a", "agent-a", 1,
                           ("conversation:text",), ("text",), ("text",), now - 1, now + 900),
        {"conversation_id": "conversation-memory", "agent_id": "agent-a", "agent_version": 1,
         "config": config or {}, "runtime_models": {}},
        llm_factory=lambda _model: llm, memory_writer=writer,
    )


async def settle(session):
    """等后台提炼记忆的任务跑完。"""
    for _ in range(50):
        if not session._memory_tasks:
            return
        await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_what_the_role_remembers_goes_into_the_prompt_along_with_its_name_and_how_to_address_the_user():
    llm = RecordingLlm()
    session = session_with(llm, config={"systemPrompt": "你是用户的朋友。", "profileName": "小秋", "userAddress": "阿远"})
    session.seed_memories(["用户下个月有一场面试", "  ", "用户不吃香菜"])

    await session.handle_text(TextTurnInput("request-a", "今天有点累"))

    system = llm.dialogues[0][0]["content"]
    assert "你的名字是小秋。" in system
    assert "用户希望你这样称呼对方：阿远。" in system
    assert "- 用户下个月有一场面试" in system and "- 用户不吃香菜" in system
    # 平台守则仍然在最后，排在角色设定和记忆之后。
    assert system.index("用户不吃香菜") < system.index(PLATFORM_SAFETY_POLICY.strip())


@pytest.mark.asyncio
async def test_recalling_a_memory_or_earlier_chat_must_not_add_details_the_user_never_gave():
    llm = RecordingLlm()
    session = session_with(llm, config={"systemPrompt": "你是用户的朋友。"})
    session.seed_memories(["用户12月28日项目出了岔子，被领导当众批评了"])

    await session.handle_text(TextTurnInput("request-a", "你还记得是因为什么吗"))

    system = llm.dialogues[0][0]["content"]
    assert RECALL_FIDELITY_NOTE in system
    assert "上午" in RECALL_FIDELITY_NOTE and "地点" in RECALL_FIDELITY_NOTE and "人物" in RECALL_FIDELITY_NOTE
    assert "按现在的时间去推测" in RECALL_FIDELITY_NOTE
    assert system.index("<now>") < system.index(RECALL_FIDELITY_NOTE) < system.index("<platform_safety>")


@pytest.mark.asyncio
async def test_the_recall_note_is_left_out_when_there_is_nothing_to_recall_yet():
    llm = RecordingLlm()
    session = session_with(llm, config={"systemPrompt": "你是用户的朋友。"})

    await session.handle_text(TextTurnInput("request-a", "今天有点累"))
    assert RECALL_FIDELITY_NOTE not in llm.dialogues[0][0]["content"]

    # 有了上一轮，回复里可能会提到它，就要带上。
    await session.handle_text(TextTurnInput("request-b", "刚才说到哪了"))
    second = next(d for d in llm.dialogues[1:] if "只输出一个 JSON 数组" not in d[0]["content"])
    assert RECALL_FIDELITY_NOTE in second[0]["content"]


@pytest.mark.asyncio
async def test_a_turn_adds_what_is_worth_remembering_and_the_next_turn_already_knows_it():
    written = []

    async def writer(items):
        written.append(items)

    llm = RecordingLlm()
    session = session_with(llm, writer)

    await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))
    await settle(session)

    assert written == [["用户养了一只叫年糕的猫"]]
    await session.handle_text(TextTurnInput("request-b", "它今天把杯子打翻了"))
    await settle(session)
    assert "- 用户养了一只叫年糕的猫" in llm.dialogues[-2][0]["content"]
    # 第二轮提炼出来的还是同一件事，不会重复记。
    assert written == [["用户养了一只叫年糕的猫"]]


@pytest.mark.asyncio
async def test_nothing_is_extracted_from_a_short_reply_or_without_somewhere_to_keep_it():
    written = []
    llm = RecordingLlm()
    session = session_with(llm, lambda items: written.append(items))
    await session.handle_text(TextTurnInput("request-a", "嗯嗯"))
    await settle(session)
    assert written == []
    assert len(llm.dialogues) == 1

    # API Key 的会话没有“用户 + 角色”的记忆，不去提炼。
    plain = RecordingLlm()
    session = session_with(plain)
    await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))
    await settle(session)
    assert len(plain.dialogues) == 1


@pytest.mark.asyncio
async def test_a_failed_or_malformed_extraction_never_disturbs_the_conversation():
    def broken(_items):
        raise RuntimeError("manager-api is down")

    session = session_with(RecordingLlm(), broken)
    events = await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))
    await settle(session)
    assert events[-1].event_type == "turn.completed"

    written = []
    session = session_with(RecordingLlm(extraction="我觉得没有什么要记的"), lambda items: written.append(items))
    await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))
    await settle(session)
    assert written == []


@pytest.mark.asyncio
async def test_memory_extraction_uses_its_own_llm_so_each_usage_row_keeps_its_own_tokens():
    writers = []
    usages = []
    history = []

    class Metered:
        def __init__(self, output, prompt_tokens, completion_tokens):
            self.output = output
            self.usage = {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens}
            self.last_usage = None

        def response(self, _session_id, _dialogue):
            self.last_usage = dict(self.usage)
            return iter([self.output])

    reply_llm = Metered("散步是个好习惯。", 101, 11)
    memory_llm = Metered('["用户喜欢散步"]', 41, 7)
    created = [reply_llm, memory_llm]
    session = session_with(reply_llm, lambda items: writers.append(items))
    session._llm_factory = lambda _model: created.pop(0)
    session._memory_usage_writer = lambda item: usages.append(item)
    session._history_writer = lambda item: history.append(item)

    await session.handle_text(TextTurnInput("request-a", "我喜欢每天散步"))
    await settle(session)

    assert writers == [["用户喜欢散步"]]
    assert created == []  # 主回复和提炼各用一个 provider 实例
    assert history[0]["usage"]["prompt_tokens"] == 101
    assert history[0]["usage"]["completion_tokens"] == 11
    memory_usage = usages[0]["usage"]
    assert usages[0]["turn_id"].startswith("memory-")
    assert memory_usage["usage_type"] == "memory" and memory_usage["input_mode"] == "memory"
    assert memory_usage["prompt_tokens"] == 41 and memory_usage["completion_tokens"] == 7
    assert memory_usage["first_text_ms"] is None and memory_usage["tts_chars"] == 0


@pytest.fixture
def log_lines():
    from loguru import logger

    lines = []
    sink = logger.add(lambda message: lines.append(message.record["message"]), level="INFO")
    yield lines
    logger.remove(sink)


@pytest.mark.asyncio
async def test_every_extraction_outcome_leaves_a_log_line_without_any_content(log_lines):
    """以前提炼的任何结果都不留痕迹，线上分不清“没什么可记”和“记不下来”。"""
    said = "我养了一只猫，叫年糕"

    class BrokenLlm(RecordingLlm):
        def response(self, session_id, dialogue):
            if "只输出一个 JSON 数组" in dialogue[0]["content"]:
                raise ConnectionError("gateway unavailable")
            return super().response(session_id, dialogue)

    def broken_writer(_items):
        raise RuntimeError("manager-api is down")

    cases = [
        (RecordingLlm(extraction="[]"), lambda items: None,
         "memory_extraction_completed conversation=conversation-memory extracted=0 output=empty"),
        (RecordingLlm(extraction="  "), lambda items: None,
         "memory_extraction_completed conversation=conversation-memory extracted=0 output=blank"),
        (RecordingLlm(extraction="我觉得没有什么要记的"), lambda items: None,
         "memory_extraction_completed conversation=conversation-memory extracted=0 output=invalid"),
        (BrokenLlm(), lambda items: None,
         "memory_extraction_failed conversation=conversation-memory stage=llm error_type=ConnectionError"),
        (RecordingLlm(), broken_writer,
         "memory_write_failed conversation=conversation-memory extracted=1 error_type=RuntimeError"),
        (RecordingLlm(), lambda items: 1,
         "memory_write_succeeded conversation=conversation-memory extracted=1 added=1"),
    ]
    for llm, writer, expected in cases:
        log_lines.clear()
        session = session_with(llm, writer)
        events = await session.handle_text(TextTurnInput("request-a", said))
        await settle(session)
        assert events[-1].event_type == "turn.completed"
        memory_lines = [line for line in log_lines if line.startswith("memory_")]
        assert memory_lines == [expected]
        assert not any(said in line or "年糕" in line for line in log_lines)


@pytest.mark.asyncio
async def test_the_drain_waits_for_extraction_but_never_cancels_it(monkeypatch, log_lines):
    import core.public_conversation.session as session_module

    monkeypatch.setattr(session_module, "MEMORY_DRAIN_TIMEOUT_SECONDS", 0.01)
    release = asyncio.Event()
    written = []

    async def slow_writer(items):
        await release.wait()
        written.append(items)

    session = session_with(RecordingLlm(), slow_writer)
    await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))

    await session.drain_memory_tasks()
    assert "memory_extraction_drain_timeout conversation=conversation-memory pending=1" in log_lines
    # 超时只记日志：提炼留在后台继续，写入照样完成。
    release.set()
    await settle(session)
    assert written == [["用户养了一只叫年糕的猫"]]


def test_parsing_keeps_only_new_short_statements():
    known = ["用户养了一只叫年糕的猫"]
    assert parse_memory_items('好的：["用户养了一只叫年糕的猫。", "用户 在准备面试", 3, ""]', known) == ["用户 在准备面试"]
    assert parse_memory_items("[]", known) == []
    assert parse_memory_items("没有", known) == []
    assert parse_memory_items('{"a": 1}', known) == []
    assert len(parse_memory_items(str(["用户的第%d件事" % i for i in range(9)]).replace("'", '"'), [])) == 5


def test_the_extraction_prompt_keeps_ongoing_events_and_plans_but_not_passing_moods_or_small_talk():
    prompt = MEMORY_EXTRACTION_PROMPT
    worth, skip = prompt.split("不要记的：")
    assert "正在经历或计划的事" in worth and "工作出了问题" in worth and "写上日期" in worth
    assert "稳定的个人信息" in worth
    # 情绪本身不记，但引起情绪的那件事要记。上一版这两条写在一起，当天的烦心事被判成了空。
    assert "没有具体事情的情绪" in skip and "记那件事" in skip
    for excluded in ("寒暄", "用户问角色的问题", "一次性小事", "只和眼下有关", "想让角色做恋人", "没有新信息"):
        assert excluded in skip
    assert "只输出一个 JSON 数组" in prompt


def test_extraction_messages_carry_today_so_recent_events_are_dated():
    from datetime import datetime

    from core.public_conversation.opening import LOCAL_ZONE

    dialogue = memory_extraction_dialogue(["用户养了一只叫年糕的猫"], "今天项目出了岔子", "听着就够呛",
                                          datetime(2026, 12, 27, 3, 50, tzinfo=LOCAL_ZONE))
    assert dialogue[0] == {"role": "system", "content": MEMORY_EXTRACTION_PROMPT}
    user = dialogue[1]["content"]
    assert user.startswith("今天是12月27日周日。")
    assert "- 用户养了一只叫年糕的猫" in user
    assert user.index("用户刚说的话：今天项目出了岔子") < user.index("角色的回复：听着就够呛")


@pytest.mark.asyncio
async def test_the_session_sends_exactly_the_shared_extraction_messages():
    llm = RecordingLlm()
    session = session_with(llm, lambda items: None)
    await session.handle_text(TextTurnInput("request-a", "我养了一只猫，叫年糕"))
    await settle(session)
    extraction = llm.dialogues[-1]
    assert extraction[0]["content"] == MEMORY_EXTRACTION_PROMPT
    assert extraction[1]["content"].startswith("今天是")


def test_the_fixed_extraction_inputs_cover_both_sides():
    import json
    from pathlib import Path

    data = json.loads((Path(__file__).parent / "fixtures" / "memory_extraction_cases.json").read_text("utf-8"))
    cases = data["cases"]
    assert len({case["id"] for case in cases}) == len(cases)
    remember = [case for case in cases if case["expect"] == "remember"]
    skip = [case for case in cases if case["expect"] == "skip"]
    assert len(remember) >= 5 and len(skip) >= 5
    assert any(case.get("known") for case in skip)
    assert any(case["text"].startswith("今天项目出了岔子") for case in remember)
    kinds = {case["kind"] for case in skip}
    assert {"寒暄", "一时的情绪", "对角色的提问"} <= kinds


@pytest.mark.asyncio
async def test_a_crisis_turn_is_kept_in_the_record_but_never_extracted_into_memory():
    written = []
    llm = RecordingLlm()
    session = session_with(llm, lambda items: written.append(items))

    events = await session.handle_text(TextTurnInput("request-a", "我有点不想活了，脑子里闪过伤害自己的念头。"))
    await settle(session)

    assert events[-1].event_type == "turn.completed"
    # 只调用了一次模型（回复），没有提炼。
    assert len(llm.dialogues) == 1
    assert written == []
    assert session.history().details["items"][0]["text"].startswith("我有点不想活了")

    # 之后的普通对话照常提炼。
    await session.handle_text(TextTurnInput("request-b", "我养了一只猫，叫年糕"))
    await settle(session)
    assert len(llm.dialogues) == 3
    assert written == [["用户养了一只叫年糕的猫"]]
