import base64
import asyncio
import time

import pytest

from core.public_conversation.protocol import AudioTurnInput, RuntimeTokenClaims, TextTurnInput
from core.public_conversation.session import PublicConversationSession

# 上下文里角色之前的回复会补上情绪协议的头部。
H = '{"emotion":"neutral"}\n'


def claims():
    now = int(time.time())
    return RuntimeTokenClaims(
        "conversation-a", "user-a", "agent-a", 4,
        ("conversation:text", "conversation:audio"), ("text", "audio"), ("text", "audio"),
        now - 1, now + 900,
    )


class FakeLlm:
    tools_enabled = False

    def response(self, _session_id, _dialogue):
        assert all(message.get("role") in {"system", "user", "assistant"} for message in _dialogue)
        assert _dialogue[-1]["role"] == "user"
        assert all("tools" not in message and "mcp" not in message for message in _dialogue)
        return iter(["你好", "呀。"])


class FakeAsr:
    async def to_playground_text(self, _pcm):
        return "音频你好"


class FakeTts:
    def to_playground_wav(self, text):
        return b"WAV:" + text.encode()


class FakeMemory:
    def __init__(self):
        self.namespace = None
        self.queries = []
        self.saved = []

    def init_memory(self, memory_namespace, llm, **kwargs):
        assert llm is not None
        self.namespace = memory_namespace

    async def query_memory(self, query):
        self.queries.append(query)
        return "用户喜欢短答案"

    async def save_memory(self, messages, session_id=None):
        self.saved.append((messages, session_id))


def make_session():
    bundle = {
        "conversation_id": "conversation-a",
        "agent_id": "agent-a",
        "agent_version": 4,
        "config": {"systemPrompt": "你是一个测试角色", "rolePrompt": "语气简洁"},
        "runtime_models": {},
    }
    return PublicConversationSession(
        claims(), bundle,
        llm_factory=lambda _model: FakeLlm(),
        asr_factory=lambda _model: FakeAsr(),
        tts_factory=lambda _model: FakeTts(),
    )


@pytest.mark.asyncio
async def test_text_turn_emits_ordered_llm_and_tts_events():
    events = await make_session().handle_text(TextTurnInput("request-a", "你好"))

    assert [event.event_type for event in events] == [
        "turn.started", "llm.delta", "llm.delta", "tts.audio", "turn.completed"
    ]
    assert [event.sequence for event in events] == [1, 2, 3, 4, 5]
    assert events[3].details["mime_type"] == "audio/wav"
    assert base64.b64decode(events[3].details["data"]).startswith(b"WAV:")


@pytest.mark.asyncio
async def test_audio_turn_emits_asr_final_before_text_pipeline():
    audio = base64.b64encode(b"pcm").decode()
    events = await make_session().handle_audio(AudioTurnInput("request-a", 0, audio, True))

    assert events[0].event_type == "turn.started"
    assert events[1].event_type == "asr.final"
    assert events[1].details["text"] == "音频你好"
    assert events[-1].event_type == "turn.completed"


class RecordingLlm:
    """Replies with a numbered answer and remembers every dialogue it was given."""

    tools_enabled = False

    def __init__(self):
        self.dialogues = []

    def response(self, _session_id, dialogue):
        self.dialogues.append([dict(message) for message in dialogue])
        return iter([f"回答{len(self.dialogues)}"])


@pytest.mark.asyncio
async def test_earlier_turns_of_the_session_are_given_to_the_model_in_order():
    llm = RecordingLlm()
    session = make_session()
    session._llm_factory = lambda _model: llm

    await session.handle_text(TextTurnInput("request-a", "我的猫叫年糕"))
    await session.handle_text(TextTurnInput("request-b", "我今天升职了"))
    await session.handle_text(TextTurnInput("request-c", "我的猫叫什么？"))

    first, _, third = llm.dialogues
    assert [message["role"] for message in first] == ["system", "user"]
    assert [(message["role"], message["content"]) for message in third[1:]] == [
        ("user", "我的猫叫年糕"), ("assistant", H + "回答1"),
        ("user", "我今天升职了"), ("assistant", H + "回答2"),
        ("user", "我的猫叫什么？"),
    ]


@pytest.mark.asyncio
async def test_context_is_bounded_and_keeps_the_most_recent_turns(monkeypatch):
    import core.public_conversation.session as session_module

    monkeypatch.setattr(session_module, "MAX_CONTEXT_TURNS", 2)
    llm = RecordingLlm()
    session = make_session()
    session._llm_factory = lambda _model: llm

    for index in range(4):
        await session.handle_text(TextTurnInput(f"request-{index}", f"第{index + 1}句"))

    last = llm.dialogues[-1]
    assert [message["content"] for message in last[1:]] == ["第2句", H + "回答2", "第3句", H + "回答3", "第4句"]

    monkeypatch.setattr(session_module, "MAX_CONTEXT_TURNS", 20)
    monkeypatch.setattr(session_module, "MAX_CONTEXT_CHARS", 8)
    await session.handle_text(TextTurnInput("request-x", "最后一句"))
    assert [message["content"] for message in llm.dialogues[-1][1:]] == ["第4句", H + "回答4", "最后一句"]


@pytest.mark.asyncio
async def test_every_turn_tells_the_model_what_time_it_is():
    llm = RecordingLlm()
    session = make_session()
    session._llm_factory = lambda _model: llm

    await session.handle_text(TextTurnInput("request-a", "通宵了"))
    await session.handle_text(TextTurnInput("request-b", "现在都下午了"))

    for dialogue in llm.dialogues:
        assert "<now>\n现在是" in dialogue[0]["content"]
    # 同一次聊天里不加时间标记，也不提标记的说明。
    assert [message["content"] for message in llm.dialogues[-1][1:]] == ["通宵了", H + "回答1", "现在都下午了"]
    assert "括号里的时间" not in llm.dialogues[-1][0]["content"]


@pytest.mark.asyncio
async def test_earlier_replies_carry_the_emotion_header_only_under_the_reply_protocol():
    llm = RecordingLlm()
    plain = make_session()
    plain.bundle = {**plain.bundle, "config": {}}
    plain._llm_factory = lambda _model: llm

    await plain.handle_text(TextTurnInput("request-a", "第一句"))
    await plain.handle_text(TextTurnInput("request-b", "第二句"))

    assert "<companion_reply_protocol>" not in llm.dialogues[-1][0]["content"]
    assert llm.dialogues[-1][2] == {"role": "assistant", "content": "回答1"}


@pytest.mark.asyncio
async def test_restored_chats_from_days_ago_are_marked_as_earlier():
    llm = RecordingLlm()
    session = make_session()
    session._llm_factory = lambda _model: llm
    now_ms = int(time.time() * 1000)
    day = 24 * 3600 * 1000
    session.seed_history([
        {"turn_id": "t1", "text": "养了十年的猫今天走了", "reply": "想说说它吗", "occurred_at": now_ms - 3 * day},
        {"turn_id": "t2", "text": "它叫年糕", "reply": "好名字", "occurred_at": now_ms - 3 * day + 60_000},
        {"turn_id": "t3", "text": "给我讲个冷知识", "reply": "猴子会记账", "occurred_at": now_ms - 10 * 60_000},
    ])

    await session.handle_text(TextTurnInput("request-a", "1"))

    dialogue = llm.dialogues[-1]
    assert [message["content"] for message in dialogue[1:]] == [
        "（3天前）养了十年的猫今天走了", H + "想说说它吗",
        "它叫年糕", H + "好名字",
        "（刚才）给我讲个冷知识", H + "猴子会记账",
        "1",
    ]
    assert "不是用户刚刚说的" in dialogue[0]["content"]


@pytest.mark.asyncio
async def test_a_failed_turn_leaves_no_half_exchange_in_the_context():
    class FailingOnce(RecordingLlm):
        def response(self, session_id, dialogue):
            if len(self.dialogues) == 1:
                self.dialogues.append([dict(message) for message in dialogue])
                raise RuntimeError("upstream unavailable")
            return super().response(session_id, dialogue)

    llm = FailingOnce()
    session = make_session()
    session._llm_factory = lambda _model: llm

    await session.handle_text(TextTurnInput("request-a", "第一句"))
    failed = await session.handle_text(TextTurnInput("request-b", "第二句"))
    await session.handle_text(TextTurnInput("request-c", "第三句"))

    assert any(event.event_type == "error" for event in failed)
    assert [message["content"] for message in llm.dialogues[-1][1:]] == ["第一句", H + "回答1", "第三句"]


class HeaderLlm:
    """A model that follows the role prompt and opens the reply with an emotion marker."""

    tools_enabled = False

    def __init__(self, chunks):
        self._chunks = chunks

    def response(self, _session_id, _dialogue):
        return iter(self._chunks)


@pytest.mark.asyncio
@pytest.mark.parametrize("chunks", [
    ["emotion: happy\n", "你好呀，", "欢迎你来。"],
    ["emo", "tion：happy\n你好呀，", "欢迎你来。"],
    ['{"emotion": "happy"}\n你好呀，', "欢迎你来。"],
    ["[emotion: happy]\n你好呀，", "欢迎你来。"],
    ["【emotion：gentle】你好呀，", "欢迎你来。"],
    ["【emo", "tion：gentle】", "你好呀，欢迎你来。"],
])
async def test_emotion_marker_never_reaches_the_text_or_the_voice(chunks):
    session = make_session()
    session._llm_factory = lambda _model: HeaderLlm(chunks)

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    spoken = "".join(event.details["text"] for event in events if event.event_type == "llm.delta")
    assert spoken == "你好呀，欢迎你来。"
    audio = next(event for event in events if event.event_type == "tts.audio")
    assert base64.b64decode(audio.details["data"]) == b"WAV:" + "你好呀，欢迎你来。".encode()
    assert events[-1].details["text"] == "你好呀，欢迎你来。"


@pytest.mark.asyncio
@pytest.mark.parametrize(("chunks", "emotion"), [
    (['{"emotion": "happy"}\n你好呀，', "欢迎你来。"], "happy"),
    (["【emo", "tion：gentle】", "你好呀，欢迎你来。"], "gentle"),
    (['{"emotion": "angry"}\n你好呀，欢迎你来。'], "neutral"),
])
async def test_the_reply_emotion_is_sent_once_before_the_text(chunks, emotion):
    session = make_session()
    session._llm_factory = lambda _model: HeaderLlm(chunks)

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    types = [event.event_type for event in events]
    assert types.count("reply.emotion") == 1
    assert types.index("reply.emotion") < types.index("llm.delta")
    marker = next(event for event in events if event.event_type == "reply.emotion")
    assert marker.details == {"emotion": emotion}
    assert marker.turn_id == events[-1].turn_id


@pytest.mark.asyncio
async def test_a_reply_without_a_marker_sends_no_emotion():
    session = make_session()
    session._llm_factory = lambda _model: HeaderLlm(["今天", "过得", "怎么样"])

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    assert all(event.event_type != "reply.emotion" for event in events)


@pytest.mark.asyncio
async def test_the_model_is_told_the_exact_marker_format():
    seen = []

    class Capture(HeaderLlm):
        def response(self, _session_id, dialogue):
            seen.extend(dialogue)
            return iter(self._chunks)

    session = make_session()
    session._llm_factory = lambda _model: Capture(['{"emotion":"gentle"}\n在的。'])

    await session.handle_text(TextTurnInput("request-a", "你好"))

    system = next(message["content"] for message in seen if message["role"] == "system")
    assert "<companion_reply_protocol>" in system
    assert system.startswith("你是一个测试角色")


@pytest.mark.asyncio
@pytest.mark.parametrize("chunks", [["【提醒】", "记得喝水"], ["（小声）", "晚安"], ["[1] 第一件事"]])
async def test_bracketed_text_that_is_not_a_marker_is_kept(chunks):
    session = make_session()
    session._llm_factory = lambda _model: HeaderLlm(chunks)

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    assert events[-1].details["text"] == "".join(chunks)


@pytest.mark.asyncio
async def test_plain_replies_stream_immediately_without_waiting_for_a_line_break():
    session = make_session()
    session._llm_factory = lambda _model: HeaderLlm(["今天", "过得", "怎么样"])

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    assert [event.details["text"] for event in events if event.event_type == "llm.delta"] == ["今天", "过得", "怎么样"]


class TaggedAsr:
    """Mimics the local SenseVoice provider, which returns the text with language and emotion tags."""

    async def speech_to_text_wrapper(self, _frames, _session_id, raise_errors=False):
        return {"content": " 音频你好 ", "language": "zh", "emotion": "🙂"}, None


@pytest.mark.asyncio
async def test_audio_turn_uses_only_the_text_of_a_tagged_transcript():
    session = make_session()
    session._asr_factory = lambda _model: TaggedAsr()
    seen = []
    original = session._run_text

    async def capture(turn_id, text, events, emit=None):
        seen.append(text)
        return await original(turn_id, text, events, emit)

    session._run_text = capture
    audio = base64.b64encode(b"pcm").decode()
    events = await session.handle_audio(AudioTurnInput("request-a", 0, audio, True))

    assert events[1].event_type == "asr.final"
    assert events[1].details["text"] == "音频你好"
    assert seen == ["音频你好"]
    assert events[-1].event_type == "turn.completed"


def test_stream_transcript_starts_an_audio_turn_without_text_scope():
    now = int(time.time())
    audio_only = PublicConversationSession(
        RuntimeTokenClaims("conversation-audio", "user-a", "agent-a", 4,
                           ("conversation:audio",), ("audio",), ("text",), now - 1, now + 900),
        {"conversation_id": "conversation-audio", "agent_id": "agent-a", "agent_version": 4,
         "config": {}, "runtime_models": {}},
    )

    turn_id, events = audio_only.begin_audio_transcript("request-a", "你好", "segment-a")

    assert turn_id
    assert events[0].event_type == "turn.started"
    assert events[0].details["input_mode"] == "audio"
    assert events[0].segment_id == "segment-a"


@pytest.mark.asyncio
async def test_duplicate_request_is_rejected_without_second_llm_call():
    session = make_session()
    await session.handle_text(TextTurnInput("request-a", "你好"))

    events = await session.handle_text(TextTurnInput("request-a", "你好"))

    assert [event.event_type for event in events] == ["error"]
    assert events[0].details["code"] == "duplicate_request"


@pytest.mark.asyncio
async def test_text_only_output_does_not_call_tts():
    now = int(time.time())
    claims_text_only = RuntimeTokenClaims(
        "conversation-text", "user-a", "agent-a", 4,
        ("conversation:text",), ("text",), ("text",), now - 1, now + 900,
    )
    tts_calls = []
    session = PublicConversationSession(
        claims_text_only,
        {"conversation_id": "conversation-text", "agent_id": "agent-a", "agent_version": 4,
         "config": {}, "runtime_models": {}},
        llm_factory=lambda _model: FakeLlm(),
        tts_factory=lambda _model: tts_calls.append(True) or FakeTts(),
    )

    events = await session.handle_text(TextTurnInput("request-text", "你好"))

    assert [event.event_type for event in events] == ["turn.started", "llm.delta", "llm.delta", "turn.completed"]
    assert tts_calls == []


@pytest.mark.asyncio
async def test_expired_session_and_cancel_are_terminal_and_idempotent():
    now = int(time.time())
    expired = PublicConversationSession(
        RuntimeTokenClaims("conversation-expired", "user-a", "agent-a", 4,
                           ("conversation:text",), ("text",), ("text",), now - 10, now - 1),
        {"conversation_id": "conversation-expired", "agent_id": "agent-a", "agent_version": 4,
         "config": {}, "runtime_models": {}},
        llm_factory=lambda _model: FakeLlm(), tts_factory=lambda _model: FakeTts(),
    )
    assert (await expired.handle_text(TextTurnInput("request-expired", "你好")))[0].event_type == "session.expired"

    session = make_session()
    turn_id, _ = session._start("cancel-request", "text")
    cancelled = await session.cancel(turn_id)
    repeated = await session.cancel(turn_id)
    assert [event.event_type for event in cancelled] == ["turn.cancelled"]
    assert repeated[0].details["code"] == "duplicate_request"
    unknown = await session.cancel("missing-turn")
    assert unknown[0].details["code"] == "unknown_turn"


@pytest.mark.asyncio
async def test_memory_uses_conversation_namespace_and_is_injected_without_leaking_events():
    memory = FakeMemory()
    captured_dialogue = []

    class MemoryLlm(FakeLlm):
        def response(self, _session_id, dialogue):
            captured_dialogue.extend(dialogue)
            return iter(["记住了。"])

    now = int(time.time())
    claims_memory = RuntimeTokenClaims(
        "conversation-memory", "user-a", "agent-a", 4,
        ("conversation:text",), ("text",), ("text",), now - 1, now + 900,
    )
    session = PublicConversationSession(
        claims_memory,
        {"conversation_id": "conversation-memory", "agent_id": "agent-a", "agent_version": 4,
         "config": {"systemPrompt": "系统", "memoryNamespace": "public:user-a:agent-a:conversation-memory"},
         "runtime_models": {"Memory": {"type": "fake-memory"}}},
        llm_factory=lambda _model: MemoryLlm(),
        tts_factory=lambda _model: FakeTts(),
    )
    session._memory_factory = lambda _model: memory

    events = await session.handle_text(TextTurnInput("request-memory", "我喜欢短答案"))

    assert memory.namespace == "public:user-a:agent-a:conversation-memory"
    assert memory.queries == ["我喜欢短答案"]
    assert memory.saved[0][1] == "conversation-memory"
    assert "用户喜欢短答案" in captured_dialogue[0]["content"]
    assert all("用户喜欢短答案" not in str(event.details) for event in events)


@pytest.mark.asyncio
async def test_memory_provider_failure_does_not_remove_primary_reply():
    class FailingMemory(FakeMemory):
        async def query_memory(self, _query):
            raise RuntimeError("provider unavailable")

        async def save_memory(self, _messages, session_id=None):
            raise RuntimeError("provider unavailable")

    now = int(time.time())
    claims_memory = RuntimeTokenClaims(
        "conversation-memory-failure", "user-a", "agent-a", 4,
        ("conversation:text",), ("text",), ("text",), now - 1, now + 900,
    )
    session = PublicConversationSession(
        claims_memory,
        {"conversation_id": "conversation-memory-failure", "agent_id": "agent-a", "agent_version": 4,
         "config": {"memoryNamespace": "public:failure"}, "runtime_models": {"Memory": {"type": "fake-memory"}}},
        llm_factory=lambda _model: FakeLlm(), tts_factory=lambda _model: FakeTts(),
    )
    session._memory_factory = lambda _model: FailingMemory()

    events = await session.handle_text(TextTurnInput("request-memory-failure", "你好"))

    assert events[-1].event_type == "turn.completed"


@pytest.mark.asyncio
async def test_published_skill_prompt_is_selected_without_exposing_tools():
    captured_dialogue = []

    class SkillLlm(FakeLlm):
        def response(self, _session_id, dialogue):
            captured_dialogue.extend(dialogue)
            return iter(["按技能回复。"])

    now = int(time.time())
    claims_skill = RuntimeTokenClaims(
        "conversation-skill", "user-a", "agent-a", 4,
        ("conversation:text",), ("text",), ("text",), now - 1, now + 900,
    )
    session = PublicConversationSession(
        claims_skill,
        {"conversation_id": "conversation-skill", "agent_id": "agent-a", "agent_version": 4,
         "config": {"skills": [{
             "id": "skill-weather", "version": 2, "packageVersion": 2,
             "packageSha256": "a" * 64, "name": "天气", "description": "天气",
             "executionPrompt": "先确认城市，再回答天气。", "semanticThreshold": 0.7,
             "responseMode": "LLM", "timeoutMs": 30000, "failureMessage": None,
             "bindingPriority": 10, "triggers": [{"type": "KEYWORD", "value": "天气", "priority": 0,
                                                     "caseSensitive": False, "enabled": True}],
             "toolNames": [], "defaults": {},
         }]}, "runtime_models": {}},
        llm_factory=lambda _model: SkillLlm(),
    )

    events = await session.handle_text(TextTurnInput("request-skill", "今天的天气怎么样"))

    assert events[-1].event_type == "turn.completed"
    assert "先确认城市，再回答天气。" in captured_dialogue[0]["content"]
    assert "tool" not in captured_dialogue[0]["content"].lower()


@pytest.mark.asyncio
async def test_completed_turns_are_available_through_bounded_history():
    session = make_session()
    await session.handle_text(TextTurnInput("request-history", "你好"))

    history = session.history(20).to_dict()

    assert history["type"] == "conversation.history"
    assert history["details"]["items"][0]["text"] == "你好"
    assert history["details"]["items"][0]["reply"] == "你好呀。"


@pytest.mark.asyncio
async def test_session_rejects_turns_after_completed_quota():
    session = make_session()
    session._completed_turns.update({f"turn-{index}" for index in range(100)})

    events = await session.handle_text(TextTurnInput("request-quota", "你好"))

    assert events[0].details["code"] == "turn_quota_exceeded"


class MeteredLlm:
    """Reports token usage the way the OpenAI-compatible provider does."""

    tools_enabled = False

    def __init__(self):
        self.last_usage = None

    def response(self, _session_id, _dialogue):
        self.last_usage = {"prompt_tokens": 321, "completion_tokens": 12}
        return iter(["好的", "呀"])


def metered_session(writer, config=None):
    bundle = {
        "conversation_id": "conversation-a", "agent_id": "agent-a", "agent_version": 4,
        "config": {"systemPrompt": "你是一个测试角色", **(config or {})},
        "runtime_models": {"LLM": {"model_name": "deepseek-chat"}},
    }
    return PublicConversationSession(
        claims(), bundle,
        llm_factory=lambda _model: MeteredLlm(),
        asr_factory=lambda _model: FakeAsr(),
        tts_factory=lambda _model: FakeTts(),
        history_writer=writer,
    )


@pytest.mark.asyncio
async def test_each_completed_turn_reports_what_it_used():
    written = []

    async def writer(item):
        written.append(item)
        return {"remaining_turns": 5}

    session = metered_session(writer)
    await session.handle_text(TextTurnInput("request-a", "你好呀"))

    usage = written[0]["usage"]
    assert usage["input_mode"] == "text"
    assert usage["llm_model"] == "deepseek-chat"
    assert usage["input_chars"] == 3
    assert usage["reply_chars"] == 3
    assert usage["tts_chars"] == 3
    assert usage["prompt_tokens"] == 321
    assert usage["completion_tokens"] == 12
    assert usage["first_text_ms"] is not None and usage["total_ms"] >= usage["first_text_ms"]
    # 用量只随上报走，不混进会话内的对话历史。
    assert "usage" not in session.history().details["items"][0]


@pytest.mark.asyncio
async def test_no_new_turn_starts_once_todays_allowance_is_used_up():
    async def writer(_item):
        return {"remaining_turns": 0}

    session = metered_session(writer)
    first = await session.handle_text(TextTurnInput("request-a", "你好"))
    second = await session.handle_text(TextTurnInput("request-b", "还在吗"))

    assert first[-1].event_type == "turn.completed"
    assert [event.event_type for event in second] == ["error"]
    assert second[0].details["code"] == "daily_quota_exceeded"
    assert second[0].details["retryable"] is False


@pytest.mark.asyncio
async def test_failed_turn_has_a_friendly_message_and_logs_no_provider_details_to_client():
    class BrokenLlm:
        def response(self, _session_id, _dialogue):
            raise RuntimeError("provider secret detail")

    session = make_session()
    session._llm_factory = lambda _model: BrokenLlm()
    events = await session.handle_text(TextTurnInput("request-failure", "请回答这句话"))

    failure = events[-1]
    assert failure.details["code"] == "turn_failed"
    assert failure.details["message"] == "这次没接上，请稍后再试一次。"
    assert "provider secret detail" not in str(failure.details)


@pytest.mark.asyncio
async def test_memory_drain_has_a_timeout():
    import core.public_conversation.session as session_module

    session_module.MEMORY_DRAIN_TIMEOUT_SECONDS = 0.01
    session = make_session()
    session._memory_tasks.add(asyncio.create_task(asyncio.sleep(30)))

    await session.drain_memory_tasks()

    assert not session._memory_tasks


@pytest.mark.asyncio
async def test_a_session_only_gets_as_many_turns_as_the_user_has_left_today():
    async def writer(_item):
        return None

    session = metered_session(writer, {"turnBudget": 1})
    await session.handle_text(TextTurnInput("request-a", "你好"))
    blocked = await session.handle_audio(AudioTurnInput("request-b", 0, base64.b64encode(b"pcm").decode(), True))

    assert blocked[0].details["code"] == "daily_quota_exceeded"

    unlimited = metered_session(writer, {"turnBudget": "oops"})
    events = await unlimited.handle_text(TextTurnInput("request-a", "你好"))
    assert events[-1].event_type == "turn.completed"


def test_a_local_speech_model_is_loaded_once_and_shared_by_every_session(monkeypatch):
    import sys
    import types
    from types import SimpleNamespace

    import core.public_conversation.session as session_module

    created = []

    def create_instance(kind, config, delete_audio):
        instance = SimpleNamespace(
            kind=kind, config=config,
            interface_type=SimpleNamespace(name="LOCAL" if kind == "fun_local" else "STREAM"))
        created.append(instance)
        return instance

    fake_asr = types.ModuleType("core.utils.asr")
    fake_asr.create_instance = create_instance
    monkeypatch.setitem(sys.modules, "core.utils.asr", fake_asr)
    import core.utils
    monkeypatch.setattr(core.utils, "asr", fake_asr, raising=False)
    monkeypatch.setattr(session_module, "_SHARED_ASR", {})

    local = {"type": "fun_local", "model_dir": "models/SenseVoiceSmall", "language": "auto"}
    first = session_module.shared_asr_instance(local)
    second = session_module.shared_asr_instance(dict(reversed(list(local.items()))))
    assert first is second
    assert len(created) == 1

    # 换了配置就是另一份模型。
    other = session_module.shared_asr_instance({**local, "language": "zh"})
    assert other is not first

    # 云端的流式识别按连接保留状态，每个会话各用各的。
    stream = {"type": "doubao_stream", "appid": "x"}
    assert session_module.shared_asr_instance(stream) is not session_module.shared_asr_instance(stream)
    assert len(created) == 4


@pytest.mark.asyncio
async def test_the_first_sentence_is_spoken_while_the_model_is_still_writing():
    class SlowLlm:
        def response(self, _session_id, _dialogue):
            for chunk in ["今天天气真不错，", "适合出门走走。", "顺便", "晒晒太阳吧！"]:
                # 模型一段一段往外写，中间有间隔。
                time.sleep(0.02)
                yield chunk

    class Tts:
        audio_file_type = "mp3"

        def __init__(self):
            self.spoken = []

        async def text_to_speak(self, text, _output_file):
            self.spoken.append(text)
            return b"MP3:" + text.encode()

    tts = Tts()
    session = PublicConversationSession(
        claims(),
        {"conversation_id": "conversation-a", "agent_id": "agent-a", "agent_version": 4,
         "config": {"systemPrompt": "你是一个测试角色"}, "runtime_models": {}},
        llm_factory=lambda _model: SlowLlm(), tts_factory=lambda _model: tts,
    )
    order = []

    async def emit(event):
        order.append(event.event_type)

    item = TextTurnInput("request-a", "今天适合做什么")
    turn_id, events = session.begin_text(item)
    events = await session.finish_text(turn_id, item.text, events, emit)

    assert tts.spoken == ["今天天气真不错，适合出门走走。", "顺便晒晒太阳吧！"]
    audio = [event for event in events if event.event_type == "tts.audio"]
    assert [event.details["segment_index"] for event in audio] == [0, 1]
    assert [event.details["text"] for event in audio] == tts.spoken
    # 类型按合成服务声明的格式标注，手机浏览器靠它决定能不能播。
    assert {event.details["mime_type"] for event in audio} == {"audio/mpeg"}
    # 第一句的语音在最后一段文字之前就发出去了。
    first_audio = order.index("tts.audio")
    last_text = len(order) - 1 - order[::-1].index("llm.delta")
    assert first_audio < last_text
    assert order[-1] == "turn.completed"
    assert session._speech == {}
