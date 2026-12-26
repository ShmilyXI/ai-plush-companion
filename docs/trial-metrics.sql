-- 七天试用指标 SQL。以下版本假定 PR 35 已增加 ai_conversation_usage.usage_type，主回复为 reply。
-- 旧库没有 usage_type 时，把 usage_type = 'reply' 条件替换为 input_mode NOT IN ('opening', 'memory')。

-- 首次对话完成率。分母是邀请码批次内注册用户，分子是完成至少一轮主回复的注册用户。
WITH cohort_users AS (
  SELECT u.id AS user_id
  FROM sys_user u
  JOIN ai_invite_code_use use_log ON use_log.user_id = u.id
  JOIN ai_invite_code code ON code.id = use_log.code_id
  WHERE u.super_admin = 0
    AND code.code NOT IN ('TEST_BATCH_CODE') -- 替换为要排除的测试邀请码批次
), first_turn AS (
  SELECT DISTINCT user_id
  FROM ai_conversation_usage
  WHERE first_party = 1 AND input_mode <> 'opening' AND usage_type = 'reply'
)
SELECT COUNT(first_turn.user_id) / NULLIF(COUNT(cohort_users.user_id), 0) AS first_conversation_completion_rate
FROM cohort_users LEFT JOIN first_turn ON first_turn.user_id = cohort_users.user_id;

-- 次日主动回访。首聊日期后第二天出现主回复即算回访。
WITH first_chat AS (
  SELECT user_id, MIN(usage_date) AS first_day
  FROM ai_conversation_usage
  WHERE first_party = 1 AND user_id <> 0 AND input_mode <> 'opening' AND usage_type = 'reply'
    AND user_id NOT IN (SELECT use_log.user_id FROM ai_invite_code_use use_log JOIN ai_invite_code code ON code.id = use_log.code_id WHERE code.code IN ('TEST_BATCH_CODE'))
  GROUP BY user_id
)
SELECT COUNT(DISTINCT u.user_id) / NULLIF(COUNT(DISTINCT first_chat.user_id), 0) AS d1_return_rate
FROM first_chat
LEFT JOIN ai_conversation_usage u
  ON u.user_id = first_chat.user_id
 AND u.usage_date = DATE_ADD(first_chat.first_day, INTERVAL 1 DAY)
 AND u.first_party = 1 AND u.user_id <> 0 AND u.input_mode <> 'opening' AND u.usage_type = 'reply'
 AND u.user_id NOT IN (SELECT use_log.user_id FROM ai_invite_code_use use_log JOIN ai_invite_code code ON code.id = use_log.code_id WHERE code.code IN ('TEST_BATCH_CODE'));

-- 单次访问轮数和时长。相邻主回复间隔超过 30 分钟开始新访问，时长取该访问首尾记录时间。
WITH reply_rows AS (
  SELECT user_id, conversation_id, created_at,
         CASE WHEN LAG(created_at) OVER (PARTITION BY user_id ORDER BY created_at) IS NULL
                   OR TIMESTAMPDIFF(MINUTE, LAG(created_at) OVER (PARTITION BY user_id ORDER BY created_at), created_at) > 30
              THEN 1 ELSE 0 END AS new_visit
  FROM ai_conversation_usage
  WHERE first_party = 1 AND input_mode <> 'opening' AND usage_type = 'reply'
), visits AS (
  SELECT user_id, SUM(new_visit) OVER (PARTITION BY user_id ORDER BY created_at) AS visit_no, created_at
  FROM reply_rows
)
SELECT user_id, visit_no, COUNT(*) AS rounds,
       TIMESTAMPDIFF(SECOND, MIN(created_at), MAX(created_at)) AS duration_seconds
FROM visits
GROUP BY user_id, visit_no;

-- 按访客标识统计登录漏斗。匿名入口把 visitor_id 放在 props 中。
SELECT name, COUNT(DISTINCT JSON_UNQUOTE(JSON_EXTRACT(props, '$.visitor_id'))) AS visitors
FROM ai_client_event
WHERE name IN ('login_page_viewed', 'sms_requested', 'sms_verified', 'registration_succeeded')
  AND JSON_VALID(props) AND JSON_UNQUOTE(JSON_EXTRACT(props, '$.visitor_id')) IS NOT NULL
GROUP BY name;

-- 打开了但当天没有主回复的人数。
SELECT COUNT(DISTINCT e.user_id) AS opened_without_reply
FROM ai_client_event e
WHERE e.name = 'app_opened' AND e.user_id <> 0
  AND NOT EXISTS (
    SELECT 1 FROM ai_conversation_usage u
    WHERE u.user_id = e.user_id AND u.usage_date = e.event_date
      AND u.first_party = 1 AND u.input_mode <> 'opening' AND u.usage_type = 'reply'
  );

-- 排除测试账号。把 TEST_BATCH_CODE 换成测试邀请码批次，可在以上查询的用户集合或每条用量查询中加入：
-- AND user_id NOT IN (SELECT use_log.user_id FROM ai_invite_code_use use_log JOIN ai_invite_code code ON code.id = use_log.code_id WHERE code.code IN ('TEST_BATCH_CODE'))

-- 访客漏斗和打开未说话指标在新库执行。旧库无 usage_type 时将 usage_type = 'reply' 替换为 input_mode NOT IN ('opening','memory')。
