ALTER TABLE `ai_conversation_usage`
  ADD COLUMN `usage_type` varchar(16) NOT NULL DEFAULT 'reply' COMMENT '用量类型(reply 主回复，memory 记忆提炼)' AFTER `input_mode`;
