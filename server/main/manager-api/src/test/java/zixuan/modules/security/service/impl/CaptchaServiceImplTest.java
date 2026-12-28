package zixuan.modules.security.service.impl;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import zixuan.modules.sms.service.SmsService;

/** 核对验证码前先把输入法带进来的空格和全角字符整理掉。用本地缓存，不连 Redis。 */
class CaptchaServiceImplTest {
    private CaptchaServiceImpl service;
    private SmsService sms;

    @BeforeEach
    void setUp() {
        service = new CaptchaServiceImpl();
        sms = mock(SmsService.class);
        ReflectionTestUtils.setField(service, "open", false);
        ReflectionTestUtils.setField(service, "smsService", sms);
    }

    private void remember(String id, String text) {
        ReflectionTestUtils.invokeMethod(service, "setCache", id, text);
    }

    @Test
    void acceptsAnImageCaptchaWithASpaceAtEitherEnd() {
        remember("a", "ab3Kx");
        assertTrue(service.validate("a", "ab3kx ", true));
        remember("b", "ab3Kx");
        assertTrue(service.validate("b", " AB3KX", true));
        remember("c", "ab3Kx");
        assertTrue(service.validate("c", "ab3kx\u3000", true));
        remember("d", "ab3Kx");
        assertTrue(service.validate("d", "\u00A0ab3kx\u200B", true));
    }

    @Test
    void acceptsFullWidthLettersAndDigitsFromAChineseKeyboard() {
        remember("a", "ab3Kx");
        assertTrue(service.validate("a", "ａｂ３ｋｘ", true));
    }

    @Test
    void stillRejectsAWrongOrEmptyAnswerAndSpacesInTheMiddle() {
        remember("a", "ab3Kx");
        assertFalse(service.validate("a", "ab3k", true));
        remember("b", "ab3Kx");
        assertFalse(service.validate("b", "ab 3kx", true));
        remember("c", "ab3Kx");
        assertFalse(service.validate("c", "   ", true));
        assertFalse(service.validate("c", null, true));
    }

    @Test
    void anImageCaptchaCanOnlyBeCheckedOnce() {
        remember("a", "ab3Kx");
        assertFalse(service.validate("a", "wrong", true));
        assertFalse(service.validate("a", "ab3Kx", true));
    }

    @Test
    void acceptsTheFixedDebugSmsCodeWithSurroundingSpaces() {
        when(sms.fixedVerificationCode()).thenReturn("123456");
        assertTrue(service.validateSMSValidateCode("+8613800138000", " 123456 ", false));
        assertFalse(service.validateSMSValidateCode("+8613800138000", "12345", false));
    }

    @Test
    void cleansOnlyTheEnds() {
        assertEquals("ab3kx", CaptchaServiceImpl.cleanAnswer("\t ab3kx \n"));
        assertEquals("a b", CaptchaServiceImpl.cleanAnswer(" a b "));
        assertEquals("", CaptchaServiceImpl.cleanAnswer(null));
    }
}
