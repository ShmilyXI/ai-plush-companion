import asyncio
import time

import pytest

from core.public_conversation.protocol import RuntimeTokenClaims, TextTurnInput
from core.public_conversation.safety import PLATFORM_SAFETY_POLICY
from core.public_conversation.session import PublicConversationSession, parse_memory_items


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
