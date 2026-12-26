-- 将仍使用预设 EdgeTTS 默认音色的模板和角色迁移到豆包 SeedTTS 2.0。
-- 仅匹配旧默认音色，用户或运营自行调整过的音色保持不动。豆包模型或目标音色未部署时不改。
UPDATE `ai_agent_template`
SET `tts_model_id` = 'TTS_DoubaoSeedTTS2',
    `tts_voice_id` = CASE `agent_code`
        WHEN 'zixuan-companion' THEN 'TTS_DoubaoSeedTTS2_006'
        WHEN 'ache-companion' THEN 'TTS_DoubaoSeedTTS2_019'
        WHEN 'xiaoman-companion' THEN 'TTS_DoubaoSeedTTS2_008'
        WHEN 'sunian-companion' THEN 'TTS_DoubaoSeedTTS2_027'
        WHEN 'wanzhou-companion' THEN 'TTS_DoubaoSeedTTS2_010'
        WHEN 'jiangyu-companion' THEN 'TTS_DoubaoSeedTTS2_012'
        WHEN 'xiaole-companion' THEN 'TTS_DoubaoSeedTTS2_036'
        WHEN 'qiubai-companion' THEN 'TTS_DoubaoSeedTTS2_032'
        WHEN 'maple-companion' THEN 'TTS_DoubaoSeedTTS2_026'
    END
WHERE `agent_code` IN ('zixuan-companion', 'ache-companion', 'xiaoman-companion', 'sunian-companion',
                      'wanzhou-companion', 'jiangyu-companion', 'xiaole-companion', 'qiubai-companion', 'maple-companion')
  AND `tts_model_id` = 'TTS_EdgeTTS'
  AND `tts_voice_id` IN ('TTS_EdgeTTS0001', 'TTS_EdgeTTS0003', 'TTS_EdgeTTS0005', 'TTS_EdgeTTS0012', 'TTS_EdgeTTS0007')
  AND EXISTS (SELECT 1 FROM `ai_model_config` WHERE `id` = 'TTS_DoubaoSeedTTS2' AND `model_type` = 'TTS' AND `is_enabled` = 1)
  AND EXISTS (SELECT 1 FROM `ai_tts_voice` WHERE `id` = CASE `agent_code`
        WHEN 'zixuan-companion' THEN 'TTS_DoubaoSeedTTS2_006'
        WHEN 'ache-companion' THEN 'TTS_DoubaoSeedTTS2_019'
        WHEN 'xiaoman-companion' THEN 'TTS_DoubaoSeedTTS2_008'
        WHEN 'sunian-companion' THEN 'TTS_DoubaoSeedTTS2_027'
        WHEN 'wanzhou-companion' THEN 'TTS_DoubaoSeedTTS2_010'
        WHEN 'jiangyu-companion' THEN 'TTS_DoubaoSeedTTS2_012'
        WHEN 'xiaole-companion' THEN 'TTS_DoubaoSeedTTS2_036'
        WHEN 'qiubai-companion' THEN 'TTS_DoubaoSeedTTS2_032'
        WHEN 'maple-companion' THEN 'TTS_DoubaoSeedTTS2_026'
    END AND `tts_model_id` = 'TTS_DoubaoSeedTTS2');

UPDATE `ai_agent`
SET `tts_model_id` = 'TTS_DoubaoSeedTTS2',
    `tts_voice_id` = CASE `companion_template_id`
        WHEN 'template-zixuan' THEN 'TTS_DoubaoSeedTTS2_006'
        WHEN 'template-ache' THEN 'TTS_DoubaoSeedTTS2_019'
        WHEN 'template-xiaoman' THEN 'TTS_DoubaoSeedTTS2_008'
        WHEN 'template-sunian' THEN 'TTS_DoubaoSeedTTS2_027'
        WHEN 'template-wanzhou' THEN 'TTS_DoubaoSeedTTS2_010'
        WHEN 'template-jiangyu' THEN 'TTS_DoubaoSeedTTS2_012'
        WHEN 'template-xiaole' THEN 'TTS_DoubaoSeedTTS2_036'
        WHEN 'template-qiubai' THEN 'TTS_DoubaoSeedTTS2_032'
        WHEN 'template-maple' THEN 'TTS_DoubaoSeedTTS2_026'
    END
WHERE `companion_template_id` IN ('template-zixuan', 'template-ache', 'template-xiaoman', 'template-sunian',
                                 'template-wanzhou', 'template-jiangyu', 'template-xiaole', 'template-qiubai', 'template-maple')
  AND `tts_model_id` = 'TTS_EdgeTTS'
  AND `tts_voice_id` IN ('TTS_EdgeTTS0001', 'TTS_EdgeTTS0003', 'TTS_EdgeTTS0005', 'TTS_EdgeTTS0012', 'TTS_EdgeTTS0007')
  AND EXISTS (SELECT 1 FROM `ai_model_config` WHERE `id` = 'TTS_DoubaoSeedTTS2' AND `model_type` = 'TTS' AND `is_enabled` = 1)
  AND EXISTS (SELECT 1 FROM `ai_tts_voice` WHERE `id` = CASE `companion_template_id`
        WHEN 'template-zixuan' THEN 'TTS_DoubaoSeedTTS2_006'
        WHEN 'template-ache' THEN 'TTS_DoubaoSeedTTS2_019'
        WHEN 'template-xiaoman' THEN 'TTS_DoubaoSeedTTS2_008'
        WHEN 'template-sunian' THEN 'TTS_DoubaoSeedTTS2_027'
        WHEN 'template-wanzhou' THEN 'TTS_DoubaoSeedTTS2_010'
        WHEN 'template-jiangyu' THEN 'TTS_DoubaoSeedTTS2_012'
        WHEN 'template-xiaole' THEN 'TTS_DoubaoSeedTTS2_036'
        WHEN 'template-qiubai' THEN 'TTS_DoubaoSeedTTS2_032'
        WHEN 'template-maple' THEN 'TTS_DoubaoSeedTTS2_026'
    END AND `tts_model_id` = 'TTS_DoubaoSeedTTS2');
