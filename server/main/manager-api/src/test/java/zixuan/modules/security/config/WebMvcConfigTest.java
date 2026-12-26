package zixuan.modules.security.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import zixuan.modules.companion.model.vo.CompanionModelTestVO;
import zixuan.modules.invite.dto.InviteCodeCreateDTO;

class WebMvcConfigTest {

    @Test
    void modelConnectionElapsedTimeIsSerializedAsJsonNumber() throws Exception {
        ObjectMapper mapper = new WebMvcConfig().jackson2HttpMessageConverter().getObjectMapper();

        JsonNode json = mapper.readTree(mapper.writeValueAsString(
                new CompanionModelTestVO(true, 5, "连接成功")));

        assertEquals(true, json.get("elapsedMillis").isNumber());
        assertEquals(5, json.get("elapsedMillis").intValue());
    }

    @Test
    void inviteExpiryFromTheConsoleIsReadAsTheSameInstant() throws Exception {
        ObjectMapper mapper = new WebMvcConfig().jackson2HttpMessageConverter().getObjectMapper();

        // 管理台用 dayjs().toISOString() 发 UTC 时间；接口直接调用时也可能发不带时区的北京时间。
        InviteCodeCreateDTO iso = mapper.readValue("{\"expireDate\":\"2026-12-31T15:59:59.000Z\"}",
                InviteCodeCreateDTO.class);
        InviteCodeCreateDTO plain = mapper.readValue("{\"expireDate\":\"2026-12-31 23:59:59\"}",
                InviteCodeCreateDTO.class);

        InviteCodeCreateDTO offset = mapper.readValue("{\"expireDate\":\"2026-12-31T23:59:59+08:00\"}",
                InviteCodeCreateDTO.class);
        InviteCodeCreateDTO none = mapper.readValue("{\"expireDate\":null}", InviteCodeCreateDTO.class);

        long expected = java.time.Instant.parse("2026-12-31T15:59:59Z").toEpochMilli();
        assertEquals(expected, iso.getExpireDate().getTime());
        assertEquals(expected, plain.getExpireDate().getTime());
        assertEquals(expected, offset.getExpireDate().getTime());
        assertNull(none.getExpireDate());
        assertThrows(com.fasterxml.jackson.databind.JsonMappingException.class,
                () -> mapper.readValue("{\"expireDate\":\"明天\"}", InviteCodeCreateDTO.class));
    }
}
