package zixuan.modules.invite.dao;

import java.util.Date;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

import zixuan.common.dao.BaseDao;
import zixuan.modules.invite.entity.InviteCodeEntity;

@Mapper
public interface InviteCodeDao extends BaseDao<InviteCodeEntity> {

    /**
     * 占用一次使用名额。条件都写在语句里，并发下不会超发。
     *
     * <p>失效时间和 {@code now} 都由 Java 传入，经同一个 JDBC 连接按 {@code serverTimezone} 换算，
     * 所以比较的是同一个时区。不能用 {@code NOW()}：它是 MySQL 会话时区（本机是上海时间），
     * 而 expire_date 按 UTC 存，那样邀请码会比设定的时间早 8 小时失效。
     *
     * @param now 当前时间，传 {@code new Date()}
     * @return 1 表示占用成功，0 表示邀请码不可用
     */
    @Update("UPDATE ai_invite_code SET used_count = used_count + 1 "
            + "WHERE code = #{code} AND status = 1 AND used_count < max_uses "
            + "AND (expire_date IS NULL OR expire_date > #{now})")
    int consume(@Param("code") String code, @Param("now") Date now);
}
