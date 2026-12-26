package zixuan.modules.agent.service.impl;

import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.repository.IRepository;
import cn.hutool.json.JSONObject;

import lombok.AllArgsConstructor;
import zixuan.common.constant.Constant;
import zixuan.common.exception.ErrorCode;
import zixuan.common.exception.RenException;
import zixuan.common.page.PageData;
import zixuan.common.redis.RedisKeys;
import zixuan.common.redis.RedisUtils;
import zixuan.common.service.impl.BaseServiceImpl;
import zixuan.common.user.UserDetail;
import zixuan.common.utils.ConvertUtils;
import zixuan.common.utils.JsonUtils;
import zixuan.common.utils.ToolUtil;
import zixuan.modules.agent.dao.AgentDao;
import zixuan.modules.agent.dao.AgentVersionActivationAuditDao;
import zixuan.modules.agent.dao.AgentTagDao;
import zixuan.modules.agent.dto.AgentCreateDTO;
import zixuan.modules.agent.dto.AgentDTO;
import zixuan.modules.agent.dto.AgentMemoryDTO;
import zixuan.modules.agent.dto.AgentTagDTO;
import zixuan.modules.agent.dto.AgentUpdateDTO;
import zixuan.modules.agent.entity.AgentContextProviderEntity;
import zixuan.modules.agent.entity.AgentEntity;
import zixuan.modules.agent.entity.AgentVersionActivationAuditEntity;
import zixuan.modules.agent.entity.AgentPluginMapping;
import zixuan.modules.agent.entity.AgentTagEntity;
import zixuan.modules.agent.entity.AgentTemplateEntity;
import zixuan.modules.agent.service.AgentChatHistoryService;
import zixuan.modules.agent.service.AgentContextProviderService;
import zixuan.modules.agent.service.AgentPluginMappingService;
import zixuan.modules.agent.service.AgentService;
import zixuan.modules.agent.service.AgentSnapshotService;
import zixuan.modules.agent.service.AgentTagService;
import zixuan.modules.agent.service.AgentTemplateService;
import zixuan.modules.agent.vo.AgentInfoVO;
import zixuan.modules.companion.capability.dao.AgentVersionSkillBindingDao;
import zixuan.modules.companion.capability.dao.CapabilityDao;
import zixuan.modules.companion.capability.dao.CapabilityVersionDao;
import zixuan.modules.companion.capability.entity.AgentVersionSkillBindingEntity;
import zixuan.modules.companion.capability.entity.CapabilityEntity;
import zixuan.modules.companion.capability.entity.CapabilityVersionEntity;
import zixuan.modules.correctword.service.CorrectWordFileService;
import zixuan.modules.device.entity.DeviceEntity;
import zixuan.modules.device.service.DeviceService;
import zixuan.modules.model.dto.ModelProviderDTO;
import zixuan.modules.model.dto.VoiceDTO;
import zixuan.modules.model.entity.ModelConfigEntity;
import zixuan.modules.model.service.ModelConfigService;
import zixuan.modules.model.service.ModelProviderService;
import zixuan.modules.security.user.SecurityUser;
import zixuan.modules.sys.enums.SuperAdminEnum;
import zixuan.modules.timbre.service.TimbreService;

@Service
@AllArgsConstructor(onConstructor_ = @Autowired)
public class AgentServiceImpl extends BaseServiceImpl<AgentDao, AgentEntity> implements AgentService {
    private final AgentDao agentDao;
    private final AgentTagDao agentTagDao;
    private final TimbreService timbreModelService;
    private final ModelConfigService modelConfigService;
    private final RedisUtils redisUtils;
    private final DeviceService deviceService;
    private final AgentPluginMappingService agentPluginMappingService;
    private final AgentChatHistoryService agentChatHistoryService;
    private final AgentTemplateService agentTemplateService;
    private final ModelProviderService modelProviderService;
    private final AgentContextProviderService agentContextProviderService;
    private final AgentTagService agentTagService;
    private final CorrectWordFileService correctWordFileService;
    private final AgentSnapshotService agentSnapshotService;
    private final AgentVersionActivationAuditDao agentVersionActivationAuditDao;
    private final AgentVersionSkillBindingDao agentVersionSkillBindingDao;
    private final CapabilityDao capabilityDao;
    private final CapabilityVersionDao capabilityVersionDao;

    /** Keeps existing unit-test and extension construction compatible while Spring uses the full constructor. */
    public AgentServiceImpl(AgentDao agentDao, AgentTagDao agentTagDao, TimbreService timbreModelService,
            ModelConfigService modelConfigService, RedisUtils redisUtils, DeviceService deviceService,
            AgentPluginMappingService agentPluginMappingService, AgentChatHistoryService agentChatHistoryService,
            AgentTemplateService agentTemplateService, ModelProviderService modelProviderService,
            AgentContextProviderService agentContextProviderService, AgentTagService agentTagService,
            CorrectWordFileService correctWordFileService, AgentSnapshotService agentSnapshotService) {
        this(agentDao, agentTagDao, timbreModelService, modelConfigService, redisUtils, deviceService,
                agentPluginMappingService, agentChatHistoryService, agentTemplateService, modelProviderService,
                agentContextProviderService, agentTagService, correctWordFileService, agentSnapshotService,
                null, null, null, null);
    }

    @Override
    public PageData<AgentEntity> adminAgentList(Map<String, Object> params) {
        IPage<AgentEntity> page = agentDao.selectPage(
                getPage(params, "agent_name", true),
                new QueryWrapper<>());
        return new PageData<>(page.getRecords(), page.getTotal());
    }

    @Override
    public AgentInfoVO getAgentById(String id) {
        AgentInfoVO agent = agentDao.selectAgentInfoById(id);

        if (agent == null) {
            throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        }
        requireCurrentUserPermissionIfPresent(agent);

        if (agent.getMemModelId() != null && agent.getMemModelId().equals(Constant.MEMORY_NO_MEM)) {
            agent.setChatHistoryConf(Constant.ChatHistoryConfEnum.IGNORE.getCode());
        }
        if (agent.getChatHistoryConf() == null) {
            // 默认只保存文字，不保存录音。
            agent.setChatHistoryConf(Constant.ChatHistoryConfEnum.RECORD_TEXT.getCode());
        }

        // 查询上下文源配置
        AgentContextProviderEntity contextProviderEntity = agentContextProviderService.getByAgentId(id);
        if (contextProviderEntity != null) {
            agent.setContextProviders(contextProviderEntity.getContextProviders());
        }

        // 查询替换词文件ID列表
        List<String> correctWordFileIds = correctWordFileService.getAgentCorrectWordFileIds(id);
        agent.setCorrectWordFileIds(correctWordFileIds);
        agent.setCurrentVersionNo(agentSnapshotService.getCurrentVersionNo(id));

        // 无需额外查询插件列表，已通过SQL查询出来
        return agent;
    }

    @Override
    public AgentInfoVO getAgentById(String id, Long userId) {
        AgentInfoVO agent = getAgentById(id);
        requireAgentPermission(agent, userId);
        return agent;
    }

    private AgentEntity getAgentEntityOrThrow(String agentId) {
        AgentEntity agent = agentDao.selectById(agentId);
        if (agent == null) {
            throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        }
        return agent;
    }

    private boolean isCurrentUserSuperAdmin() {
        UserDetail user = SecurityUser.getUser();
        return user != null && Integer.valueOf(SuperAdminEnum.YES.value()).equals(user.getSuperAdmin());
    }

    private void requireCurrentUserPermissionIfPresent(AgentEntity agent) {
        Long userId = SecurityUser.getUserId();
        if (userId != null) {
            requireAgentPermission(agent, userId);
        }
    }

    private boolean hasAgentPermission(AgentEntity agent, Long userId) {
        if (agent == null) {
            return false;
        }
        if (isCurrentUserSuperAdmin()) {
            return true;
        }
        return userId != null && userId.equals(agent.getUserId());
    }

    private void requireAgentPermission(AgentEntity agent, Long userId) {
        if (!hasAgentPermission(agent, userId)) {
            throw new RenException(ErrorCode.NO_PERMISSION);
        }
    }

    private boolean hasDevicePermission(DeviceEntity device, Long userId) {
        if (device == null) {
            return false;
        }
        if (isCurrentUserSuperAdmin()) {
            return true;
        }
        return userId != null && userId.equals(device.getUserId());
    }

    private void requireDevicePermission(DeviceEntity device, Long userId) {
        if (!hasDevicePermission(device, userId)) {
            throw new RenException(ErrorCode.NO_PERMISSION);
        }
    }

    @Override
    public boolean insert(AgentEntity entity) {
        // 如果ID为空，自动生成一个UUID作为ID
        if (entity.getId() == null || entity.getId().trim().isEmpty()) {
            entity.setId(UUID.randomUUID().toString().replace("-", ""));
        }

        // 如果智能体编码为空，自动生成一个带前缀的编码
        if (entity.getAgentCode() == null || entity.getAgentCode().trim().isEmpty()) {
            entity.setAgentCode("AGT_" + System.currentTimeMillis());
        }

        // 如果排序字段为空，设置默认值0
        if (entity.getSort() == null) {
            entity.setSort(0);
        }

        return super.insert(entity);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void deleteAgentByUserId(Long userId) {
        List<AgentEntity> agents = baseDao.selectList(new QueryWrapper<AgentEntity>()
                .select("id")
                .eq("user_id", userId));
        for (AgentEntity agent : agents) {
            deleteAgent(agent.getId());
        }
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void deleteAgent(String agentId) {
        if (agentDao.selectByIdForUpdate(agentId) == null) {
            return;
        }
        deviceService.deleteByAgentId(agentId);
        agentChatHistoryService.deleteByAgentId(agentId, true, true);
        agentPluginMappingService.deleteByAgentId(agentId);
        agentContextProviderService.deleteByAgentId(agentId);
        correctWordFileService.deleteMappingsByAgentId(agentId);
        agentTagService.deleteAgentTags(agentId);
        agentSnapshotService.deleteByAgentId(agentId);
        deleteById(agentId);
    }

    @Override
    public List<AgentDTO> getUserAgents(Long userId, String keyword, String searchType) {
        QueryWrapper<AgentEntity> queryWrapper = new QueryWrapper<>();
        queryWrapper.eq("user_id", userId)
                .last("ORDER BY (SELECT MAX(t.created_at) FROM ai_conversation_turn t "
                        + "WHERE t.agent_id = ai_agent.id AND t.user_id = ai_agent.user_id) DESC, created_at DESC");

        if (StringUtils.isNotBlank(keyword)) {
            queryWrapper.and(w -> {
                // 按名称搜索
                w.like("agent_name", keyword);

                // 按MAC地址搜索：先查设备，再获取对应的智能体ID
                List<DeviceEntity> devices = Optional
                        .ofNullable(deviceService.searchDevicesByMacAddress(keyword, userId))
                        .orElseGet(ArrayList::new);
                List<String> agentIds = devices.stream()
                        .map(DeviceEntity::getAgentId)
                        .distinct()
                        .collect(Collectors.toList());
                if (ToolUtil.isNotEmpty(agentIds)) {
                    w.or().in("id", agentIds);
                }

                // 按标签名搜索
                List<String> tagAgentIds = agentTagService.getAgentIdsByTagName(keyword);
                if (ToolUtil.isNotEmpty(tagAgentIds)) {
                    w.or().in("id", tagAgentIds);
                }
            });
        }

        List<AgentEntity> agentEntities = baseDao.selectList(queryWrapper);
        return agentEntities.stream().map(this::buildAgentDTO).collect(Collectors.toList());
    }

    /**
     * 将AgentEntity转换为AgentDTO
     */
    private AgentDTO buildAgentDTO(AgentEntity agent) {
        AgentDTO dto = new AgentDTO();
        dto.setId(agent.getId());
        dto.setAgentName(agent.getAgentName());
        dto.setActiveVersionNo(agent.getActiveVersionNo() == null ? null : agent.getActiveVersionNo().longValue());
        dto.setSystemPrompt(agent.getSystemPrompt());
        dto.setTtsModelId(agent.getTtsModelId());
        dto.setTtsVoiceId(agent.getTtsVoiceId());

        // 获取 TTS 模型名称
        dto.setTtsModelName(modelConfigService.getModelNameById(agent.getTtsModelId()));

        // 获取 LLM 模型名称
        dto.setLlmModelName(modelConfigService.getModelNameById(agent.getLlmModelId()));

        // 获取 VLLM 模型名称
        dto.setVllmModelName(modelConfigService.getModelNameById(agent.getVllmModelId()));

        // 获取记忆模型名称
        dto.setMemModelId(agent.getMemModelId());

        // 获取 TTS 音色名称
        dto.setTtsVoiceName(timbreModelService.getTimbreNameById(agent.getTtsVoiceId()));

        // 获取智能体最近的最后连接时长
        dto.setLastConnectedAt(deviceService.getLatestLastConnectionTime(agent.getId()));

        // 获取设备数量
        dto.setDeviceCount(getDeviceCountByAgentId(agent.getId()));

        // 获取标签列表
        List<AgentTagEntity> tags = agentTagDao.selectByAgentId(agent.getId());
        if (ToolUtil.isNotEmpty(tags)) {
            dto.setTags(tags.stream().map(this::convertTagToDTO).collect(Collectors.toList()));
        }

        return dto;
    }

    private AgentTagDTO convertTagToDTO(AgentTagEntity entity) {
        AgentTagDTO dto = new AgentTagDTO();
        dto.setId(entity.getId());
        dto.setTagName(entity.getTagName());
        return dto;
    }

    @Override
    public Integer getDeviceCountByAgentId(String agentId) {
        if (StringUtils.isBlank(agentId)) {
            return 0;
        }

        // 先从Redis中获取
        Integer cachedCount = (Integer) redisUtils.get(RedisKeys.getAgentDeviceCountById(agentId));
        if (cachedCount != null) {
            return cachedCount;
        }

        // 如果Redis中没有，则从数据库查询
        Integer deviceCount = agentDao.getDeviceCountByAgentId(agentId);

        // 将结果存入Redis
        if (deviceCount != null) {
            redisUtils.set(RedisKeys.getAgentDeviceCountById(agentId), deviceCount, 60);
        }

        return deviceCount != null ? deviceCount : 0;
    }

    @Override
    public AgentEntity getDefaultAgentByMacAddress(String macAddress) {
        if (StringUtils.isEmpty(macAddress)) {
            return null;
        }
        return agentDao.getDefaultAgentByMacAddress(macAddress);
    }

    @Override
    public boolean checkAgentPermission(String agentId, Long userId) {
        AgentEntity agent = agentDao.selectById(agentId);
        return hasAgentPermission(agent, userId);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void activateVersion(String agentId, String snapshotId, Long userId) {
        AgentEntity agent = agentDao.selectByIdForUpdate(agentId);
        if (agent == null) {
            throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        }
        requireAgentPermission(agent, userId);
        var snapshot = agentSnapshotService.getSnapshot(agentId, snapshotId);
        if (snapshot == null || !agentId.equals(snapshot.getAgentId()) || snapshot.getVersionNo() == null) {
            throw new RenException("智能体配置版本不存在");
        }
        switchActiveVersion(agent, snapshot.getVersionNo(), userId);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void activateCurrentVersion(String agentId, Long userId) {
        AgentEntity agent = agentDao.selectByIdForUpdate(agentId);
        if (agent == null) {
            throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        }
        requireAgentPermission(agent, userId);
        Integer versionNo = agentSnapshotService.getCurrentVersionNo(agentId);
        if (versionNo == null || versionNo <= 0) {
            throw new RenException("智能体配置版本不存在");
        }
        switchActiveVersion(agent, versionNo, userId);
    }

    /** 把生效的版本换成 versionNo，并留一条审计记录。已经是这个版本时什么都不做。 */
    private void switchActiveVersion(AgentEntity agent, Integer versionNo, Long userId) {
        String agentId = agent.getId();
        validateSkillBindings(agentId, versionNo);
        Integer previous = agent.getActiveVersionNo();
        if (previous != null && previous.equals(versionNo)) {
            return;
        }
        if (agentDao.updateActiveVersion(agentId, versionNo, userId) != 1) {
            throw new RenException("智能体配置版本激活失败");
        }
        AgentVersionActivationAuditEntity audit = new AgentVersionActivationAuditEntity();
        audit.setAgentId(agentId);
        audit.setUserId(agent.getUserId());
        audit.setPreviousVersionNo(previous);
        audit.setActivatedVersionNo(versionNo);
        audit.setAction(previous == null ? "activate" : "switch");
        audit.setOperatorId(userId);
        audit.setCreatedAt(new Date());
        if (agentVersionActivationAuditDao != null) {
            agentVersionActivationAuditDao.insert(audit);
        }
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void publishVersion(String agentId, Long userId) {
        AgentEntity agent = agentDao.selectByIdForUpdate(agentId);
        if (agent == null) throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        requireAgentPermission(agent, userId);
        validateModelReferences(agent);
        int version = agentSnapshotService.getCurrentVersionNo(agentId);
        if (version > 0) validateSkillBindings(agentId, version);
        agentSnapshotService.createSnapshot(agentId, "publish");
    }

    // 根据id更新智能体信息
    @Override
    @Transactional(rollbackFor = Exception.class)
    public void updateAgentById(String agentId, AgentUpdateDTO dto) {
        updateAgentById(agentId, dto, true);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void updateAgentById(String agentId, AgentUpdateDTO dto, Long userId) {
        updateAgentById(agentId, dto, userId, true);
    }

    // 根据id更新智能体信息
    @Override
    @Transactional(rollbackFor = Exception.class)
    public void updateAgentById(String agentId, AgentUpdateDTO dto, boolean createSnapshot) {
        updateAgentById(agentId, dto, null, createSnapshot);
    }

    private void updateAgentById(String agentId, AgentUpdateDTO dto, Long userId, boolean createSnapshot) {
        AgentEntity lockedAgent = agentDao.selectByIdForUpdate(agentId);
        if (lockedAgent == null) {
            throw new RenException(ErrorCode.AGENT_NOT_FOUND);
        }
        if (userId == null) {
            requireCurrentUserPermissionIfPresent(lockedAgent);
        } else {
            requireAgentPermission(lockedAgent, userId);
        }

        // 锁定后查询现有实体和关联配置
        AgentEntity existingEntity = this.getAgentById(agentId);
        if (createSnapshot) {
            int currentVersionNo = agentSnapshotService.getCurrentVersionNo(agentId);
            agentSnapshotService.createSnapshot(agentId, currentVersionNo == 0 ? "initial" : "current");
        }

        // 只更新提供的非空字段
        if (dto.getAgentName() != null) {
            existingEntity.setAgentName(dto.getAgentName());
        }
        if (dto.getAgentCode() != null) {
            existingEntity.setAgentCode(dto.getAgentCode());
        }
        if (dto.getAsrModelId() != null) {
            existingEntity.setAsrModelId(dto.getAsrModelId());
        }
        if (dto.getVadModelId() != null) {
            existingEntity.setVadModelId(dto.getVadModelId());
        }
        if (dto.getLlmModelId() != null) {
            existingEntity.setLlmModelId(dto.getLlmModelId());
        }
        if (dto.getSlmModelId() != null) {
            existingEntity.setSlmModelId(dto.getSlmModelId());
        }
        if (dto.getVllmModelId() != null) {
            existingEntity.setVllmModelId(dto.getVllmModelId());
        }
        if (dto.getTtsModelId() != null) {
            existingEntity.setTtsModelId(dto.getTtsModelId());
        }
        if (dto.getTtsVoiceId() != null) {
            existingEntity.setTtsVoiceId(dto.getTtsVoiceId());
        }
        if (dto.getTtsLanguage() != null) {
            existingEntity.setTtsLanguage(dto.getTtsLanguage());
        }
        if (dto.getTtsVolume() != null) {
            existingEntity.setTtsVolume(dto.getTtsVolume());
        }
        if (dto.getTtsRate() != null) {
            existingEntity.setTtsRate(dto.getTtsRate());
        }
        if (dto.getTtsPitch() != null) {
            existingEntity.setTtsPitch(dto.getTtsPitch());
        }
        if (dto.getMemModelId() != null) {
            existingEntity.setMemModelId(dto.getMemModelId());
        }
        if (dto.getIntentModelId() != null) {
            existingEntity.setIntentModelId(dto.getIntentModelId());
        }
        if (dto.getSystemPrompt() != null) {
            existingEntity.setSystemPrompt(dto.getSystemPrompt());
        }
        if (dto.getSummaryMemory() != null) {
            existingEntity.setSummaryMemory(dto.getSummaryMemory());
        }
        if (dto.getChatHistoryConf() != null) {
            existingEntity.setChatHistoryConf(dto.getChatHistoryConf());
        }
        if (dto.getLangCode() != null) {
            existingEntity.setLangCode(dto.getLangCode());
        }
        if (dto.getLanguage() != null) {
            existingEntity.setLanguage(dto.getLanguage());
        }
        if (dto.getSort() != null) {
            existingEntity.setSort(dto.getSort());
        }

        // 更新函数插件信息
        List<AgentUpdateDTO.FunctionInfo> functions = dto.getFunctions();
        if (functions != null) {
            // 1. 收集本次提交的 pluginId
            List<String> newPluginIds = functions.stream()
                    .map(AgentUpdateDTO.FunctionInfo::getPluginId)
                    .toList();

            // 2. 查询当前agent现有的所有映射
            List<AgentPluginMapping> existing = agentPluginMappingService.list(
                    new QueryWrapper<AgentPluginMapping>()
                            .eq("agent_id", agentId));
            Map<String, AgentPluginMapping> existMap = existing.stream()
                    .collect(Collectors.toMap(AgentPluginMapping::getPluginId, Function.identity()));

            // 3. 构造所有要 保存或更新 的实体
            List<AgentPluginMapping> allToPersist = functions.stream().map(info -> {
                AgentPluginMapping m = new AgentPluginMapping();
                m.setAgentId(agentId);
                m.setPluginId(info.getPluginId());
                m.setParamInfo(JsonUtils.toJsonString(info.getParamInfo()));
                AgentPluginMapping old = existMap.get(info.getPluginId());
                if (old != null) {
                    // 已存在，设置id表示更新
                    m.setId(old.getId());
                }
                return m;
            }).toList();

            // 4. 拆分：已有ID的走更新，无ID的走插入
            List<AgentPluginMapping> toUpdate = allToPersist.stream()
                    .filter(m -> m.getId() != null)
                    .toList();
            List<AgentPluginMapping> toInsert = allToPersist.stream()
                    .filter(m -> m.getId() == null)
                    .toList();

            if (!toUpdate.isEmpty()) {
                agentPluginMappingService.updateBatchById(toUpdate, IRepository.DEFAULT_BATCH_SIZE);
            }
            if (!toInsert.isEmpty()) {
                agentPluginMappingService.saveBatch(toInsert, IRepository.DEFAULT_BATCH_SIZE);
            }

            // 5. 删除本次不在提交列表里的插件映射
            List<Long> toDelete = existing.stream()
                    .filter(old -> !newPluginIds.contains(old.getPluginId()))
                    .map(AgentPluginMapping::getId)
                    .toList();
            if (!toDelete.isEmpty()) {
                agentPluginMappingService.removeByIds(toDelete);
            }
        }

        // 设置更新者信息
        UserDetail user = SecurityUser.getUser();
        existingEntity.setUpdater(user.getId());
        existingEntity.setUpdatedAt(new Date());

        // 更新记忆策略
        // 删除所有记录
        if (existingEntity.getMemModelId() != null && existingEntity.getMemModelId().equals(Constant.MEMORY_NO_MEM)) {
            agentChatHistoryService.deleteByAgentId(existingEntity.getId(), true, true);
            existingEntity.setSummaryMemory("");
            // 删除记忆
        } else if (existingEntity.getMemModelId() != null
                && existingEntity.getMemModelId().equals(Constant.MEMORY_MEM_REPORT_ONLY)) {
            existingEntity.setSummaryMemory("");
        }

        // 更新上下文源配置
        if (dto.getContextProviders() != null) {
            AgentContextProviderEntity contextEntity = new AgentContextProviderEntity();
            contextEntity.setAgentId(agentId);
            contextEntity.setContextProviders(dto.getContextProviders());
            agentContextProviderService.saveOrUpdateByAgentId(contextEntity);
        }

        // 更新替换词文件关联
        if (dto.getCorrectWordFileIds() != null) {
            correctWordFileService.saveAgentCorrectWords(agentId, dto.getCorrectWordFileIds());
        }

        // 更新智能体标签
        if (dto.getTagNames() != null || dto.getTagIds() != null) {
            agentTagService.saveAgentTags(agentId, dto.getTagIds(), dto.getTagNames());
        }

        validateModelReferences(existingEntity);
        boolean b = validateLLMIntentParams(existingEntity.getLlmModelId(), existingEntity.getIntentModelId());
        if (!b) {
            throw new RenException(ErrorCode.LLM_INTENT_PARAMS_MISMATCH);
        }
        this.updateById(existingEntity);
        if (createSnapshot) {
            agentSnapshotService.createSnapshot(agentId, "config");
        }
    }

    private void validateModelReferences(AgentEntity agent) {
        if (modelConfigService == null) return;
        Map<String, String> references = new LinkedHashMap<>();
        references.put("asrModelId", agent.getAsrModelId());
        references.put("vadModelId", agent.getVadModelId());
        references.put("llmModelId", agent.getLlmModelId());
        references.put("slmModelId", agent.getSlmModelId());
        references.put("vllmModelId", agent.getVllmModelId());
        references.put("ttsModelId", agent.getTtsModelId());
        references.put("memModelId", agent.getMemModelId());
        references.put("intentModelId", agent.getIntentModelId());
        for (Map.Entry<String, String> reference : references.entrySet()) {
            if (StringUtils.isBlank(reference.getValue())) continue;
            ModelConfigEntity model = modelConfigService.getModelByIdFromCache(reference.getValue());
            if (model == null || Integer.valueOf(0).equals(model.getIsEnabled())) {
                throw new RenException(reference.getKey() + " 引用的模型不存在或未启用");
            }
            validateModelCredentials(reference.getKey(), model);
        }
    }

    private void validateModelCredentials(String field, ModelConfigEntity model) {
        JSONObject config = model.getConfigJson();
        if (config == null) return;
        for (String key : config.keySet()) {
            String normalized = key.toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z0-9]", "");
            if (!(normalized.contains("apikey") || normalized.contains("accesskey")
                    || normalized.contains("secret") || normalized.contains("token")
                    || normalized.contains("password") || normalized.contains("credential"))) {
                continue;
            }
            Object value = config.get(key);
            if (value == null || (value instanceof String text && StringUtils.isBlank(text))) {
                throw new RenException(field + " 引用的模型缺少凭据字段: " + key);
            }
        }
    }

    private void validateSkillBindings(String agentId, Integer versionNo) {
        if (agentVersionSkillBindingDao == null || capabilityDao == null || capabilityVersionDao == null) {
            return;
        }
        List<AgentVersionSkillBindingEntity> bindings = agentVersionSkillBindingDao.selectList(
                new QueryWrapper<AgentVersionSkillBindingEntity>()
                        .eq("agent_id", agentId).eq("version_no", versionNo).eq("enabled", 1));
        for (AgentVersionSkillBindingEntity binding : bindings) {
            if (StringUtils.isBlank(binding.getSkillId())) {
                throw new RenException("Skill 引用不能为空");
            }
            CapabilityEntity capability = capabilityDao.selectById(binding.getSkillId());
            if (capability == null || Integer.valueOf(1).equals(capability.getDeleted())
                    || !"SKILL".equalsIgnoreCase(capability.getType())
                    || capability.getPublishedVersion() == null) {
                throw new RenException("Skill " + binding.getSkillId() + " 不存在或未发布");
            }
            String mode = StringUtils.defaultIfBlank(binding.getVersionMode(), "LATEST").toUpperCase();
            if (!"LATEST".equals(mode) && !"FIXED".equals(mode)) {
                throw new RenException("Skill " + binding.getSkillId() + " 版本策略无效");
            }
            Integer resolvedVersion = "FIXED".equals(mode)
                    ? binding.getFixedVersion() : capability.getPublishedVersion();
            if (resolvedVersion == null
                    || capabilityVersionDao.selectVersion(binding.getSkillId(), resolvedVersion) == null) {
                throw new RenException("Skill " + binding.getSkillId() + " 版本不存在");
            }
        }
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void updateAgentMemoryByDeviceMacAddress(String macAddress, AgentMemoryDTO dto, Long userId) {
        DeviceEntity device = deviceService.getDeviceByMacAddress(macAddress);
        if (device == null || StringUtils.isBlank(device.getAgentId()) || dto == null) {
            return;
        }

        requireDevicePermission(device, userId);

        AgentUpdateDTO agentUpdateDTO = new AgentUpdateDTO();
        agentUpdateDTO.setSummaryMemory(dto.getSummaryMemory());
        updateAgentById(device.getAgentId(), agentUpdateDTO, userId, false);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void deleteAgentById(String agentId, Long userId) {
        AgentEntity agent = getAgentEntityOrThrow(agentId);
        requireAgentPermission(agent, userId);
        deleteAgent(agentId);
    }

    /**
     * 验证大语言模型和意图识别的参数是否符合匹配
     *
     * @param llmModelId    大语言模型id
     * @param intentModelId 意图识别id
     * @return T 匹配 : F 不匹配
     */
    private boolean validateLLMIntentParams(String llmModelId, String intentModelId) {
        if (StringUtils.isBlank(llmModelId)) {
            return true;
        }
        ModelConfigEntity llmModelData = modelConfigService.selectById(llmModelId);
        String type = llmModelData.getConfigJson().get("type").toString();
        // 如果查询大语言模型是openai或者ollama，意图识别选参数都可以
        if ("openai".equals(type) || "ollama".equals(type)) {
            return true;
        }
        // 除了openai和ollama的类型，不可以选择id为Intent_function_call（函数调用）的意图识别
        return !"Intent_function_call".equals(intentModelId);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public String createAgent(AgentCreateDTO dto) {
        // 转换为实体
        AgentEntity entity = ConvertUtils.sourceToTarget(dto, AgentEntity.class);

        // 获取默认模板
        AgentTemplateEntity template = agentTemplateService.getDefaultTemplate();
        if (template != null) {
            // 设置模板中的默认值
            entity.setAsrModelId(template.getAsrModelId());
            entity.setVadModelId(template.getVadModelId());
            entity.setLlmModelId(template.getLlmModelId());
            entity.setVllmModelId(template.getVllmModelId());
            entity.setTtsModelId(template.getTtsModelId());

            if (template.getTtsVoiceId() == null && template.getTtsModelId() != null) {
                ModelConfigEntity ttsModel = modelConfigService.selectById(template.getTtsModelId());
                if (ttsModel != null && ttsModel.getConfigJson() != null) {
                    Map<String, Object> config = ttsModel.getConfigJson();
                    String voice = (String) config.get("voice");
                    if (StringUtils.isBlank(voice)) {
                        voice = (String) config.get("speaker");
                    }
                    VoiceDTO timbre = timbreModelService.getByVoiceCode(template.getTtsModelId(), voice);
                    if (timbre != null) {
                        template.setTtsVoiceId(timbre.getId());
                    }
                }
            }

            entity.setTtsVoiceId(template.getTtsVoiceId());
            entity.setTtsLanguage(defaultIfBlank(template.getTtsLanguage(),
                    timbreModelService.getDefaultLanguageById(entity.getTtsVoiceId())));
            entity.setMemModelId(template.getMemModelId());
            entity.setIntentModelId(template.getIntentModelId());
            entity.setSystemPrompt(template.getSystemPrompt());
            entity.setSummaryMemory(template.getSummaryMemory());
            if (Constant.MEMORY_NO_MEM.equals(entity.getMemModelId())
                    || Constant.MEMORY_MEM_REPORT_ONLY.equals(entity.getMemModelId())) {
                entity.setSummaryMemory("");
            }

            // 根据记忆模型类型设置默认的chatHistoryConf值
            if (template.getMemModelId() != null) {
                if (template.getMemModelId().equals("Memory_nomem")) {
                    // 无记忆功能的模型，默认不记录聊天记录
                    entity.setChatHistoryConf(0);
                } else {
                    // 有记忆功能的模型，默认只记录文字，不保存用户的录音
                    entity.setChatHistoryConf(Constant.ChatHistoryConfEnum.RECORD_TEXT.getCode());
                }
            } else {
                entity.setChatHistoryConf(template.getChatHistoryConf());
            }

            entity.setLangCode(template.getLangCode());
            entity.setLanguage(template.getLanguage());
        }

        if (entity.getSlmModelId() == null) {
            String defaultSlmModelId = getDefaultLLMModelId();
            if (defaultSlmModelId != null) {
                entity.setSlmModelId(defaultSlmModelId);
            }
        }

        // 设置用户ID和创建者信息
        UserDetail user = SecurityUser.getUser();
        entity.setUserId(user.getId());
        entity.setCreator(user.getId());
        entity.setCreatedAt(new Date());

        // 保存智能体
        insert(entity);

        // 设置默认插件
        List<AgentPluginMapping> toInsert = new ArrayList<>();
        // 播放音乐、查天气、查新闻
        String[] pluginIds = new String[] { "SYSTEM_PLUGIN_MUSIC", "SYSTEM_PLUGIN_WEATHER",
                "SYSTEM_PLUGIN_NEWS_NEWSNOW" };
        for (String pluginId : pluginIds) {
            ModelProviderDTO provider = modelProviderService.getById(pluginId);
            if (provider == null) {
                continue;
            }
            AgentPluginMapping mapping = new AgentPluginMapping();
            mapping.setPluginId(pluginId);

            Map<String, Object> paramInfo = new HashMap<>();
            List<Map<String, Object>> fields = JsonUtils.parseMapList(provider.getFields());
            if (fields != null) {
                for (Map<String, Object> field : fields) {
                    paramInfo.put((String) field.get("key"), field.get("default"));
                }
            }
            mapping.setParamInfo(JsonUtils.toJsonString(paramInfo));
            mapping.setAgentId(entity.getId());
            toInsert.add(mapping);
        }
        // 保存默认插件
        agentPluginMappingService.saveBatch(toInsert, IRepository.DEFAULT_BATCH_SIZE);
        agentSnapshotService.createSnapshot(entity.getId(), "initial");
        Integer initialVersion = agentSnapshotService.getCurrentVersionNo(entity.getId());
        if (initialVersion != null) {
            agentDao.updateActiveVersion(entity.getId(), initialVersion, user.getId());
            AgentVersionActivationAuditEntity audit = new AgentVersionActivationAuditEntity();
            audit.setAgentId(entity.getId());
            audit.setUserId(entity.getUserId());
            audit.setActivatedVersionNo(initialVersion);
            audit.setAction("initial");
            audit.setOperatorId(user.getId());
            audit.setCreatedAt(new Date());
            if (agentVersionActivationAuditDao != null) {
                agentVersionActivationAuditDao.insert(audit);
            }
        }
        return entity.getId();
    }

    private String defaultIfBlank(String value, String defaultValue) {
        return StringUtils.isBlank(value) ? defaultValue : value;
    }

    private String getDefaultLLMModelId() {
        try {
            List<ModelConfigEntity> llmConfigs = modelConfigService.getEnabledModelsByType("LLM");
            if (llmConfigs == null || llmConfigs.isEmpty()) {
                return null;
            }

            for (ModelConfigEntity config : llmConfigs) {
                if (config.getIsDefault() != null && config.getIsDefault() == 1) {
                    return config.getId();
                }
            }

            return llmConfigs.get(0).getId();
        } catch (Exception e) {
            return null;
        }
    }

}
