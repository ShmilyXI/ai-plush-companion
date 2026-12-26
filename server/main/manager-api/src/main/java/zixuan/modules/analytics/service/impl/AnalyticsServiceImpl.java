package zixuan.modules.analytics.service.impl;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

import org.springframework.stereotype.Service;

import cn.hutool.json.JSONObject;
import lombok.extern.slf4j.Slf4j;
import zixuan.modules.analytics.dao.AnalyticsDao;
import zixuan.modules.analytics.dao.AnalyticsDao.ActivityRow;
import zixuan.modules.analytics.dao.AnalyticsDao.EventCountRow;
import zixuan.modules.analytics.dao.AnalyticsDao.LatencyRow;
import zixuan.modules.analytics.dao.AnalyticsDao.SignupRow;
import zixuan.modules.analytics.dto.ClientEventsDTO;
import zixuan.modules.analytics.service.AnalyticsService;
import zixuan.common.redis.RedisKeys;
import zixuan.common.redis.RedisUtils;

@Slf4j
@Service
public class AnalyticsServiceImpl implements AnalyticsService {
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final Pattern EVENT_NAME = Pattern.compile("^[a-z][a-z0-9_]{1,39}$");
    private static final Pattern PROP_NAME = Pattern.compile("^[a-z][a-z0-9_]{0,31}$");
    private static final int MAX_EVENTS_PER_REQUEST = 20;
    private static final int MAX_PROPS = 8;
    private static final int MAX_PROP_TEXT = 80;
    private static final int MAX_PROPS_LENGTH = 500;
    /**
     * 登录前的事件每小时最多记多少条：每个访客标识、每个来源地址、全站合计。
     * 全站合计不依赖浏览器能写的任何东西，即使来源地址被伪造、访客标识随便换，一小时最多也只写这么多行。
     */
    static final int ANONYMOUS_VISITOR_HOURLY_MAX = 60;
    static final int ANONYMOUS_IP_HOURLY_MAX = 600;
    static final int ANONYMOUS_GLOBAL_HOURLY_MAX = 2000;
    private static final long ANONYMOUS_WINDOW_SECONDS = 3600;
    private static final long LIMIT_WARNING_INTERVAL_MS = 60_000;
    private static final Pattern VISITOR_ID = Pattern.compile("^[A-Za-z0-9_-]{16,64}$");
    private static final int[] RETENTION_DAYS = { 1, 7, 30 };

    private final AnalyticsDao dao;
    private final RedisUtils redisUtils;

    /** 上次因为达到限额打警告日志的时间。被刷时每分钟最多一条，不让日志也被刷满。 */
    private final AtomicLong lastLimitWarningAt = new AtomicLong();

    public AnalyticsServiceImpl(AnalyticsDao dao, RedisUtils redisUtils) {
        this.dao = dao;
        this.redisUtils = redisUtils;
    }

    /** 登录前能上报的事件。登录后才有的（app_opened、page_hidden 等）不在这里。 */
    static final Set<String> ANONYMOUS_EVENTS = Set.of("login_page_viewed", "sms_requested", "captcha_failed",
            "sms_verified", "registration_failed", "registration_succeeded", "registration_started_from_sms");

    @Override
    public int recordEvents(Long userId, ClientEventsDTO dto) {
        if (userId == null || dto == null || dto.getEvents() == null) {
            return 0;
        }
        LocalDate today = LocalDate.now(ZONE);
        int recorded = 0;
        for (ClientEventsDTO.Item item : dto.getEvents()) {
            if (recorded >= MAX_EVENTS_PER_REQUEST) {
                break;
            }
            if (item == null || item.getName() == null || !EVENT_NAME.matcher(item.getName()).matches()) {
                continue;
            }
            dao.insertEvent(today, userId, item.getName(), props(item.getProps()));
            recorded++;
        }
        return recorded;
    }

    /**
     * 登录前的事件记在用户 0 上，属性里带浏览器生成的访客标识。只收白名单里的事件名，
     * 按访客标识、来源地址和全站合计三层限额，超出的直接丢弃并打一条警告日志（不含地址和标识）。
     */
    @Override
    public int recordAnonymousEvents(String sourceIp, ClientEventsDTO dto) {
        if (dto == null || dto.getEvents() == null) {
            return 0;
        }
        List<ClientEventsDTO.Item> accepted = dto.getEvents().stream().limit(MAX_EVENTS_PER_REQUEST)
                .filter(item -> item != null && ANONYMOUS_EVENTS.contains(item.getName())).toList();
        if (accepted.isEmpty()) {
            return 0;
        }
        // 没有合格访客标识的请求共用一个桶，不把浏览器传来的任意字符串拼进 Redis 的键。
        String visitorId = accepted.stream().filter(item -> item.getProps() != null)
                .map(item -> item.getProps().get("visitor_id"))
                .filter(String.class::isInstance).map(String.class::cast)
                .filter(value -> VISITOR_ID.matcher(value).matches()).findFirst().orElse("unknown");
        String ip = sourceIp == null || sourceIp.isBlank() ? "unknown" : sourceIp;
        List<String> keys = List.of(RedisKeys.getAnonymousClientEventGlobalKey(),
                RedisKeys.getAnonymousClientEventIpKey(ip), RedisKeys.getAnonymousClientEventVisitorKey(visitorId));
        int[] limits = { ANONYMOUS_GLOBAL_HOURLY_MAX, ANONYMOUS_IP_HOURLY_MAX, ANONYMOUS_VISITOR_HOURLY_MAX };
        String[] buckets = { "全站", "来源地址", "访客" };
        int allowed = accepted.size();
        String limitedBy = null;
        for (int index = 0; index < keys.size(); index++) {
            long remaining = limits[index] - used(keys.get(index));
            if (remaining < allowed) {
                allowed = (int) Math.max(remaining, 0);
                limitedBy = buckets[index];
            }
        }
        if (limitedBy != null) {
            warnLimited(limitedBy, accepted.size() - allowed);
        }
        LocalDate today = LocalDate.now(ZONE);
        for (ClientEventsDTO.Item item : accepted.subList(0, allowed)) {
            dao.insertEvent(today, 0L, item.getName(), props(item.getProps()));
            for (String key : keys) {
                redisUtils.increment(key, ANONYMOUS_WINDOW_SECONDS);
            }
        }
        return allowed;
    }

    private long used(String key) {
        Object value = redisUtils.get(key);
        if (value == null) {
            return 0;
        }
        try {
            return Long.parseLong(String.valueOf(value));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private void warnLimited(String bucket, int dropped) {
        long now = System.currentTimeMillis();
        long last = lastLimitWarningAt.get();
        if (now - last >= LIMIT_WARNING_INTERVAL_MS && lastLimitWarningAt.compareAndSet(last, now)) {
            log.warn("登录前事件达到{}每小时限额，丢弃 {} 条；这一小时内的登录漏斗数据可能不全", bucket, dropped);
        }
    }

    @Override
    public Map<String, Object> overview(int days) {
        int safeDays = Math.min(Math.max(days, 1), 60);
        LocalDate today = LocalDate.now(ZONE);
        LocalDate since = today.minusDays(safeDays - 1L);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("cohorts", cohorts(since, today));
        result.put("latency", latency(since));
        result.put("events", events(since));
        return result;
    }

    /**
     * 按注册日期分组的留存。第 N 日留存指注册后的第 N 天当天有过对话。
     * 第 N 天还没过完时不给数字，避免把“还没到”看成“没回来”。
     */
    private List<Map<String, Object>> cohorts(LocalDate since, LocalDate today) {
        Date sinceInstant = Date.from(since.atStartOfDay(ZONE).toInstant());
        Map<Long, Set<LocalDate>> activeDays = new HashMap<>();
        for (ActivityRow row : dao.activeDays(since)) {
            if (row.getUserId() != null && row.getDay() != null) {
                activeDays.computeIfAbsent(row.getUserId(), key -> new HashSet<>()).add(row.getDay());
            }
        }
        Map<LocalDate, List<Long>> bySignupDay = new TreeMap<>(Collections.reverseOrder());
        for (SignupRow row : dao.signups(sinceInstant)) {
            if (row.getUserId() == null || row.getCreatedAt() == null) {
                continue;
            }
            // 注册时间是一个时刻，按上海时间折算成日期，不依赖数据库连接的时区设置。
            LocalDate day = row.getCreatedAt().toInstant().atZone(ZONE).toLocalDate();
            bySignupDay.computeIfAbsent(day, key -> new ArrayList<>()).add(row.getUserId());
        }
        List<Map<String, Object>> cohorts = new ArrayList<>();
        for (Map.Entry<LocalDate, List<Long>> entry : bySignupDay.entrySet()) {
            LocalDate signupDay = entry.getKey();
            List<Long> users = entry.getValue();
            Map<String, Object> cohort = new LinkedHashMap<>();
            cohort.put("date", signupDay.toString());
            cohort.put("size", users.size());
            cohort.put("activated", users.stream()
                    .filter(user -> !activeDays.getOrDefault(user, Set.of()).isEmpty()).count());
            for (int offset : RETENTION_DAYS) {
                LocalDate target = signupDay.plusDays(offset);
                cohort.put("d" + offset, target.isBefore(today)
                        ? users.stream().filter(user -> activeDays.getOrDefault(user, Set.of()).contains(target)).count()
                        : null);
            }
            cohorts.add(cohort);
        }
        return cohorts;
    }

    /** 每天首字耗时的中位数和 90 分位。 */
    private List<Map<String, Object>> latency(LocalDate since) {
        Map<LocalDate, List<Integer>> byDay = new TreeMap<>(Collections.reverseOrder());
        for (LatencyRow row : dao.firstTextTimes(since)) {
            if (row.getDay() != null && row.getFirstTextMs() != null && row.getFirstTextMs() >= 0) {
                byDay.computeIfAbsent(row.getDay(), key -> new ArrayList<>()).add(row.getFirstTextMs());
            }
        }
        List<Map<String, Object>> result = new ArrayList<>();
        for (Map.Entry<LocalDate, List<Integer>> entry : byDay.entrySet()) {
            List<Integer> values = entry.getValue();
            Collections.sort(values);
            Map<String, Object> day = new LinkedHashMap<>();
            day.put("date", entry.getKey().toString());
            day.put("turns", values.size());
            day.put("p50", percentile(values, 50));
            day.put("p90", percentile(values, 90));
            result.add(day);
        }
        return result;
    }

    private List<Map<String, Object>> events(LocalDate since) {
        List<Map<String, Object>> result = new ArrayList<>();
        for (EventCountRow row : dao.eventCounts(since)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("date", row.getDay() == null ? null : row.getDay().toString());
            item.put("name", row.getName());
            item.put("total", row.getTotal());
            item.put("users", row.getUsers());
            result.add(item);
        }
        return result;
    }

    /** 最近邻取法：第 p 百分位是排好序后位于 ceil(p% × n) 的那个值。 */
    static int percentile(List<Integer> sorted, int percent) {
        int index = (int) Math.ceil(percent / 100.0 * sorted.size()) - 1;
        return sorted.get(Math.min(Math.max(index, 0), sorted.size() - 1));
    }

    /**
     * 只保留少量简单的属性。属性里不能放对话内容：值过长的文字被截断，嵌套结构直接丢弃。
     */
    private String props(Map<String, Object> props) {
        if (props == null || props.isEmpty()) {
            return null;
        }
        JSONObject kept = new JSONObject();
        for (Map.Entry<String, Object> entry : props.entrySet()) {
            if (kept.size() >= MAX_PROPS || entry.getKey() == null || !PROP_NAME.matcher(entry.getKey()).matches()) {
                continue;
            }
            Object value = entry.getValue();
            if (value instanceof Number || value instanceof Boolean) {
                kept.set(entry.getKey(), value);
            } else if (value instanceof String text) {
                kept.set(entry.getKey(), text.length() > MAX_PROP_TEXT ? text.substring(0, MAX_PROP_TEXT) : text);
            }
        }
        if (kept.isEmpty()) {
            return null;
        }
        String json = kept.toString();
        return json.length() > MAX_PROPS_LENGTH ? null : json;
    }
}
