-- 七天试用的指标查询（MySQL 8）。全部是只读的聚合查询，结果里没有手机号和对话内容。
--
-- 用前改两处：
--   @trial_start        试用从哪天开始（上海时间的日期）。
--   'TRIAL_INVITE_CODE' 换成试用专用的邀请码，出现在第 1、2、3、5 条查询的 trial_users 里。库里的邀请码
--                       统一存成大写，照大写填。真实的邀请码只在跑查询时填，不要提交进仓库。
--
-- 试用用户：试用开始后用试用邀请码注册、不是管理员的账号。第 1、2、3、5 条都用这个口径。
-- 只认试用邀请码，用别的邀请码注册的账号（包括内部测试）都不算进来；所以内部测试不要用试用邀请码注册。
-- 第 4 条登录漏斗不经过 trial_users：它按浏览器访客算，登录前不知道是谁、用的哪个邀请码，
-- 排除不了内部测试，也会算进用其他邀请码注册的人。
--
-- 「主回复」是用户说了一句、角色回答了一轮（失败的轮次不记用量）。ai_conversation_usage 里还有角色
-- 主动开口的开场白（input_mode = 'opening'），PR 35 合并后还会有提炼记忆的用量。两种库的写法：
--   旧库（没有 usage_type 列）：input_mode IN ('text', 'audio')
--   新库（PR 35 加了 usage_type）：usage_type = 'reply' AND input_mode <> 'opening'
-- PR 35 写记忆用量时把 input_mode 也写成 'memory'，所以旧库写法在新库上结果相同，下面统一用旧库写法，
-- 两种库都能直接跑。如果以后记忆用量不再写 input_mode = 'memory'，就要换成新库写法。
--
-- 「今天」按上海时间算，不依赖数据库的时区设置：DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR)。
--
-- 时间列的时区见 docs/product-analytics.md。ai_invite_code_use.used_at 存的是 UTC，和上海日期比较前先把
-- @trial_start 换成 UTC 时刻（@trial_start_utc），否则试用第一天上海时间 0 点到 8 点注册的人会被漏掉。

SET @trial_start = DATE('2026-12-01');
SET @trial_start_utc = TIMESTAMP(@trial_start) - INTERVAL 8 HOUR;

-- 1. 首次对话完成率：试用用户里完成过至少一轮主回复的比例。
WITH trial_users AS (
  SELECT u.id AS user_id
  FROM sys_user u
  JOIN ai_invite_code_use use_log ON use_log.user_id = u.id
  JOIN ai_invite_code code ON code.id = use_log.code_id
  WHERE u.super_admin = 0
    AND code.code = 'TRIAL_INVITE_CODE'
    AND use_log.used_at >= @trial_start_utc
), replied AS (
  SELECT DISTINCT user_id
  FROM ai_conversation_usage
  WHERE first_party = 1 AND user_id <> 0 AND input_mode IN ('text', 'audio')
)
SELECT COUNT(*) AS trial_users,
       COUNT(replied.user_id) AS completed_first_conversation,
       COUNT(replied.user_id) / NULLIF(COUNT(*), 0) AS first_conversation_completion_rate
FROM trial_users
LEFT JOIN replied ON replied.user_id = trial_users.user_id;

-- 2. 次日主动回访：首次主回复那天的第二天又有主回复。
-- 分母只算「第二天已经过完」的人：首聊在今天或昨天的人还没有完整的一天来回访，算进去会把比例拉低。
-- 这和管理台“留存与体验”页的做法一致（那一天还没过完时不给数字）。
WITH trial_users AS (
  SELECT u.id AS user_id
  FROM sys_user u
  JOIN ai_invite_code_use use_log ON use_log.user_id = u.id
  JOIN ai_invite_code code ON code.id = use_log.code_id
  WHERE u.super_admin = 0
    AND code.code = 'TRIAL_INVITE_CODE'
    AND use_log.used_at >= @trial_start_utc
), replies AS (
  SELECT usage_row.user_id, usage_row.usage_date
  FROM ai_conversation_usage usage_row
  JOIN trial_users ON trial_users.user_id = usage_row.user_id
  WHERE usage_row.first_party = 1 AND usage_row.input_mode IN ('text', 'audio')
), first_chat AS (
  SELECT user_id, MIN(usage_date) AS first_day
  FROM replies
  GROUP BY user_id
), eligible AS (
  SELECT user_id, first_day
  FROM first_chat
  WHERE DATE_ADD(first_day, INTERVAL 1 DAY) < DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR)
)
SELECT COUNT(*) AS eligible_users,
       SUM(EXISTS (SELECT 1 FROM replies r
                   WHERE r.user_id = eligible.user_id
                     AND r.usage_date = DATE_ADD(eligible.first_day, INTERVAL 1 DAY))) AS returned_next_day,
       SUM(EXISTS (SELECT 1 FROM replies r
                   WHERE r.user_id = eligible.user_id
                     AND r.usage_date = DATE_ADD(eligible.first_day, INTERVAL 1 DAY))) / NULLIF(COUNT(*), 0) AS d1_return_rate
FROM eligible;

-- 3. 单次访问的轮数和时长。同一个人相邻两轮主回复隔了 30 分钟以上，就算新的一次访问；
-- 时长是这次访问第一轮到最后一轮的时间，不含读回复和听语音的时间（那部分看 page_hidden 的 duration_seconds）。
-- 要看每次访问的明细，把最后的 SELECT 换成 SELECT user_id, visit_no, rounds, duration_seconds FROM per_visit。
WITH trial_users AS (
  SELECT u.id AS user_id
  FROM sys_user u
  JOIN ai_invite_code_use use_log ON use_log.user_id = u.id
  JOIN ai_invite_code code ON code.id = use_log.code_id
  WHERE u.super_admin = 0
    AND code.code = 'TRIAL_INVITE_CODE'
    AND use_log.used_at >= @trial_start_utc
), reply_rows AS (
  SELECT usage_row.user_id, usage_row.created_at,
         CASE WHEN LAG(usage_row.created_at) OVER (PARTITION BY usage_row.user_id ORDER BY usage_row.created_at) IS NULL
                   OR TIMESTAMPDIFF(MINUTE, LAG(usage_row.created_at) OVER (PARTITION BY usage_row.user_id ORDER BY usage_row.created_at),
                                    usage_row.created_at) > 30
              THEN 1 ELSE 0 END AS new_visit
  FROM ai_conversation_usage usage_row
  JOIN trial_users ON trial_users.user_id = usage_row.user_id
  WHERE usage_row.first_party = 1 AND usage_row.input_mode IN ('text', 'audio')
), visits AS (
  SELECT user_id, created_at, SUM(new_visit) OVER (PARTITION BY user_id ORDER BY created_at) AS visit_no
  FROM reply_rows
), per_visit AS (
  SELECT user_id, visit_no, COUNT(*) AS rounds, TIMESTAMPDIFF(SECOND, MIN(created_at), MAX(created_at)) AS duration_seconds
  FROM visits
  GROUP BY user_id, visit_no
)
SELECT COUNT(*) AS visits,
       COUNT(DISTINCT user_id) AS users,
       ROUND(AVG(rounds), 1) AS avg_rounds,
       MAX(rounds) AS max_rounds,
       ROUND(AVG(duration_seconds) / 60, 1) AS avg_minutes,
       ROUND(MAX(duration_seconds) / 60, 1) AS max_minutes
FROM per_visit;

-- 4. 登录漏斗，按浏览器的访客标识（props.visitor_id）去重：
-- 看到登录页 → 请求了短信 → 短信验证通过 → 注册成功。每一步只数前面几步也都到过的访客。
-- 登录前的事件记在 user_id = 0 上，验证通过以后的事件记在真实用户上，两边靠同一个 visitor_id 接起来。
-- sms_verified 的 props.flow：login 是老用户验证码登录，login_unregistered 是在登录页验证通过后被转去注册，
-- register 是直接注册成功。只看新用户时可以在 funnel 的 verified 里加上 flow <> 'login'。
-- 访客在登录前不知道是谁，这条查询和邀请码无关，没法排除管理员和内部测试，也会算进用其他邀请码注册的人。
-- 试用期间请用单独的浏览器做内部测试，看结果时把内部测试的次数心里减掉。
WITH funnel AS (
  SELECT JSON_UNQUOTE(JSON_EXTRACT(props, '$.visitor_id')) AS visitor_id,
         MAX(name = 'login_page_viewed') AS viewed,
         MAX(name = 'sms_requested') AS requested,
         MAX(name = 'sms_verified') AS verified,
         MAX(name = 'registration_succeeded') AS registered
  FROM ai_client_event
  WHERE event_date >= @trial_start
    AND name IN ('login_page_viewed', 'sms_requested', 'sms_verified', 'registration_succeeded')
    AND JSON_VALID(props)
    AND JSON_EXTRACT(props, '$.visitor_id') IS NOT NULL
  GROUP BY visitor_id
)
SELECT COUNT(*) AS visitors,
       SUM(viewed) AS viewed_login,
       SUM(viewed AND requested) AS requested_sms,
       SUM(viewed AND requested AND verified) AS verified_sms,
       SUM(viewed AND requested AND verified AND registered) AS registered
FROM funnel;

-- 5. 打开了但当天没说话：有 app_opened、同一天没有主回复。按人和按人天各数一次。
WITH trial_users AS (
  SELECT u.id AS user_id
  FROM sys_user u
  JOIN ai_invite_code_use use_log ON use_log.user_id = u.id
  JOIN ai_invite_code code ON code.id = use_log.code_id
  WHERE u.super_admin = 0
    AND code.code = 'TRIAL_INVITE_CODE'
    AND use_log.used_at >= @trial_start_utc
), opened_days AS (
  SELECT DISTINCT e.user_id, e.event_date
  FROM ai_client_event e
  JOIN trial_users ON trial_users.user_id = e.user_id
  WHERE e.name = 'app_opened' AND e.event_date >= @trial_start
), silent_days AS (
  SELECT opened_days.user_id, opened_days.event_date
  FROM opened_days
  WHERE NOT EXISTS (
    SELECT 1 FROM ai_conversation_usage usage_row
    WHERE usage_row.user_id = opened_days.user_id
      AND usage_row.usage_date = opened_days.event_date
      AND usage_row.first_party = 1 AND usage_row.input_mode IN ('text', 'audio')
  )
)
SELECT (SELECT COUNT(DISTINCT user_id) FROM opened_days) AS users_opened,
       (SELECT COUNT(*) FROM opened_days) AS user_days_opened,
       COUNT(DISTINCT user_id) AS users_opened_without_reply,
       COUNT(*) AS user_days_opened_without_reply
FROM silent_days;
