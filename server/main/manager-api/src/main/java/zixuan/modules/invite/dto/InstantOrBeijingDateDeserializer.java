package zixuan.modules.invite.dto;

import java.io.IOException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Date;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.DeserializationContext;
import com.fasterxml.jackson.databind.JsonDeserializer;

import zixuan.common.utils.DateUtils;

/**
 * 邀请码失效时间。管理台发的是 ISO-8601 的 UTC 时间（dayjs 的 toISOString），全局的 Jackson 配置
 * 只认 "yyyy-MM-dd HH:mm:ss"，原样解析会失败，带失效时间的邀请码就生成不了。
 *
 * <p>这里两种都接受：带时区的 ISO-8601 按它自己的时区，不带时区的按北京时间（和全局配置一致），
 * 也接受毫秒时间戳。解析出来是同一个时刻，存库和比较都交给 JDBC，见 InviteCodeDao#consume。
 */
public class InstantOrBeijingDateDeserializer extends JsonDeserializer<Date> {
    private static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter PLAIN = DateTimeFormatter.ofPattern(DateUtils.DATE_TIME_PATTERN);

    @Override
    public Date deserialize(JsonParser parser, DeserializationContext context) throws IOException {
        if (parser.currentToken() == JsonToken.VALUE_NUMBER_INT) {
            return new Date(parser.getLongValue());
        }
        String text = parser.getValueAsString();
        if (text == null || text.isBlank()) {
            return null;
        }
        String value = text.trim();
        try {
            return Date.from(OffsetDateTime.parse(value).toInstant());
        } catch (DateTimeParseException ignored) {
            // 不带时区，继续往下试。
        }
        try {
            return Date.from(Instant.parse(value));
        } catch (DateTimeParseException ignored) {
            // 继续往下试。
        }
        try {
            return Date.from(LocalDateTime.parse(value, PLAIN).atZone(BEIJING).toInstant());
        } catch (DateTimeParseException ignored) {
            // 继续往下试。
        }
        try {
            return Date.from(LocalDateTime.parse(value).atZone(BEIJING).toInstant());
        } catch (DateTimeParseException error) {
            return (Date) context.handleWeirdStringValue(Date.class, value,
                    "失效时间应为 ISO-8601 或 yyyy-MM-dd HH:mm:ss");
        }
    }
}
