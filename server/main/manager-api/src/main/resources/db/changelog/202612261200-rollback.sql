-- 只回滚这次迁移实际写入的目标音色，用户或运营随后改过的设置不会被覆盖。
UPDATE `ai_agent_template`
SET `tts_model_id` = 'TTS_EdgeTTS', `tts_voice_id` = CASE `agent_code`
    WHEN 'zixuan-companion' THEN 'TTS_EdgeTTS0001'
    WHEN 'ache-companion' THEN 'TTS_EdgeTTS0005'
    WHEN 'xiaoman-companion' THEN 'TTS_EdgeTTS0003'
    WHEN 'sunian-companion' THEN 'TTS_EdgeTTS0001'
    WHEN 'wanzhou-companion' THEN 'TTS_EdgeTTS0005'
    WHEN 'jiangyu-companion' THEN 'TTS_EdgeTTS0005'
    WHEN 'xiaole-companion' THEN 'TTS_EdgeTTS0003'
    WHEN 'qiubai-companion' THEN 'TTS_EdgeTTS0001'
    WHEN 'maple-companion' THEN 'TTS_EdgeTTS0012'
END
WHERE `agent_code` IN ('zixuan-companion', 'ache-companion', 'xiaoman-companion', 'sunian-companion', 'wanzhou-companion', 'jiangyu-companion', 'xiaole-companion', 'qiubai-companion', 'maple-companion')
  AND `tts_model_id` = 'TTS_DoubaoSeedTTS2'
  AND `tts_voice_id` IN ('TTS_DoubaoSeedTTS2_006', 'TTS_DoubaoSeedTTS2_019', 'TTS_DoubaoSeedTTS2_008', 'TTS_DoubaoSeedTTS2_027', 'TTS_DoubaoSeedTTS2_010', 'TTS_DoubaoSeedTTS2_012', 'TTS_DoubaoSeedTTS2_036', 'TTS_DoubaoSeedTTS2_032', 'TTS_DoubaoSeedTTS2_026');

UPDATE `ai_agent`
SET `tts_model_id` = 'TTS_EdgeTTS', `tts_voice_id` = CASE `companion_template_id`
    WHEN 'template-zixuan' THEN 'TTS_EdgeTTS0001'
    WHEN 'template-ache' THEN 'TTS_EdgeTTS0005'
    WHEN 'template-xiaoman' THEN 'TTS_EdgeTTS0003'
    WHEN 'template-sunian' THEN 'TTS_EdgeTTS0001'
    WHEN 'template-wanzhou' THEN 'TTS_EdgeTTS0005'
    WHEN 'template-jiangyu' THEN 'TTS_EdgeTTS0005'
    WHEN 'template-xiaole' THEN 'TTS_EdgeTTS0003'
    WHEN 'template-qiubai' THEN 'TTS_EdgeTTS0001'
    WHEN 'template-maple' THEN 'TTS_EdgeTTS0012'
END
WHERE `companion_template_id` IN ('template-zixuan', 'template-ache', 'template-xiaoman', 'template-sunian', 'template-wanzhou', 'template-jiangyu', 'template-xiaole', 'template-qiubai', 'template-maple')
  AND `tts_model_id` = 'TTS_DoubaoSeedTTS2'
  AND `tts_voice_id` IN ('TTS_DoubaoSeedTTS2_006', 'TTS_DoubaoSeedTTS2_019', 'TTS_DoubaoSeedTTS2_008', 'TTS_DoubaoSeedTTS2_027', 'TTS_DoubaoSeedTTS2_010', 'TTS_DoubaoSeedTTS2_012', 'TTS_DoubaoSeedTTS2_036', 'TTS_DoubaoSeedTTS2_032', 'TTS_DoubaoSeedTTS2_026');
