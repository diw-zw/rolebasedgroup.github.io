---
id: api
title: API 参考
---

本文描述 `workloads.x-k8s.io/v1alpha2` 中 RoleBasedGroup 及相关 CRD 的 API 字段。

## CRD 清单

| Kind | API 版本 | 作用域 | 用途 |
|---|---|---|---|
| `RoleBasedGroup` | `v1alpha2` | Namespaced | 面向用户的推理拓扑。 |
| `RoleBasedGroupSet` | `v1alpha2` | Namespaced | 通过一个组模板管理多个 RoleBasedGroup。 |
| `RoleInstanceSet` | `v1alpha2` | Namespaced | 单个角色的原生工作负载。 |
| `RoleInstance` | `v1alpha2` | Namespaced | 单个推理实例及其受管 Pod。 |
| `RoleBasedGroupScalingAdapter` | `v1alpha2` | Namespaced | 单个角色的 HPA/KEDA/KPA 扩缩容目标。 |
| `CoordinatedPolicy` | `v1alpha2` | Namespaced | 跨角色更新与扩缩容策略。 |
| `ClusterEngineRuntimeProfile` | `v1alpha2` | Cluster | 可复用并被注入角色 Pod 的运行时 Profile。 |
| `RoleBasedGroupWarmup` | `v1alpha2` | Namespaced | 在承接流量前预热引擎运行时。 |
| `Instance` / `InstanceSet` | `v1alpha1` | Namespaced | 遗留内部工作负载；请使用 RoleInstance / RoleInstanceSet。 |

`RoleInstanceSet` 和 `RoleInstance` 是 v1alpha2 工作负载原语。
`InstanceSet` 是 v1alpha1 的遗留拼法，不属于 v1alpha2 API 面。

## RoleBasedGroup

| 字段 | 说明 |
|-------|------|
| `apiVersion` | `workloads.x-k8s.io/v1alpha2` |
| `kind` | `RoleBasedGroup` |
| `metadata` | 标准 Kubernetes 对象元数据 |
| `spec` | RoleBasedGroupSpec——期望状态 |
| `status` | RoleBasedGroupStatus——观测状态 |

## RoleBasedGroupSpec

| 字段 | 说明 |
|-------|------|
| `roles` | []RoleSpec——角色规格列表（必填） |
| `roleTemplates` | []RoleTemplate——可复用 Pod 模板（可选） |

## RoleSpec

| 字段 | 说明 |
|-------|------|
| `name` | string——唯一角色标识（必填） |
| `labels` | map[string]string——应用到该角色的标签 |
| `annotations` | map[string]string——应用到该角色的注解 |
| `replicas` | *int32——期望副本数（默认：1） |
| `dependencies` | []string——该角色依赖的角色名 |
| `standalonePattern` | *StandalonePattern——每个实例一个 Pod |
| `leaderWorkerPattern` | *LeaderWorkerPattern——每个实例一个 leader + workers |
| `customComponentsPattern` | *CustomComponentsPattern——异构 Pod 组 |
| `rolloutStrategy` | *RolloutStrategy——更新策略配置 |
| `minReadySeconds` | int32——被视为 Ready 前的最小秒数 |
| `scalingAdapter` | *ScalingAdapter——外部自动伸缩配置 |
| `servicePorts` | []corev1.ServicePort——该角色暴露的服务端口 |
| `engineRuntimes` | []EngineRuntime——要注入的运行时 Profile |
| `podManagementPolicy` | PodManagementPolicyType——`OrderedReady` 或 `Parallel` |

## 工作负载形态

### StandalonePattern

每个实例一个 Pod：

| 字段 | 说明 |
|-------|------|
| `template` | PodTemplateSpec——内联 Pod 模板 |
| `templateRef` | *TemplateRef——引用 roleTemplate |

### LeaderWorkerPattern

每个实例一个 leader + workers（用于张量并行）：

| 字段 | 说明 |
|-------|------|
| `size` | *int32——每个实例的总 Pod 数（1 个 leader + size-1 个 worker） |
| `restartPolicyConfig` | *[RestartPolicyConfig](#restartpolicyconfig)——重启策略、启用时机、退避和可选重建上限 |
| `restartPolicy` | RestartPolicyType——**已弃用**，请使用 `restartPolicyConfig`。仅在 `restartPolicyConfig.type` 未设置时生效 |
| `template` | PodTemplateSpec——基础 Pod 模板 |
| `templateRef` | *TemplateRef——引用 roleTemplate |
| `leaderTemplatePatch` | runtime.RawExtension——leader Pod 的 patch |
| `workerTemplatePatch` | runtime.RawExtension——worker Pod 的 patch |
| `sharedServiceSelection` | *SharedServiceSelectionPolicy——`All` 或 `LeaderOnly` |

### CustomComponentsPattern

每个实例一组异构 Pod：

| 字段 | 说明 |
|-------|------|
| `components` | []ComponentSpec——组件定义列表 |
| `restartPolicyConfig` | *[RestartPolicyConfig](#restartpolicyconfig)——重启策略、启用时机、退避和可选重建上限 |
| `restartPolicy` | RestartPolicyType——**已弃用**，请使用 `restartPolicyConfig`。仅在 `restartPolicyConfig.type` 未设置时生效 |

### ComponentSpec

| 字段 | 说明 |
|-------|------|
| `name` | string——组件标识 |
| `size` | *int32——该组件的 Pod 数 |
| `serviceName` | string——headless service 名称（可选） |
| `labels` | map[string]string——合并进该组件每个 Pod 的标签 |
| `annotations` | map[string]string——合并进该组件每个 Pod 的注解 |
| `template` | PodTemplateSpec——该组件的 Pod 模板 |

## TemplateRef

引用 roleTemplate，可带 patch：

| 字段 | 说明 |
|-------|------|
| `name` | string——要引用的 roleTemplate 名称 |
| `patch` | runtime.RawExtension——strategic merge patch |

## RoleTemplate

RBG 级可复用 Pod 模板：

| 字段 | 说明 |
|-------|------|
| `name` | string——模板标识 |
| `template` | PodTemplateSpec——Pod 模板定义 |

## RolloutStrategy

| 字段 | 说明 |
|-------|------|
| `type` | RolloutStrategyType——仅支持 `RollingUpdate` |
| `rollingUpdate` | *RollingUpdate——滚动更新配置 |

### RollingUpdate

| 字段 | 说明 |
|-------|------|
| `type` | RollingUpdateType——`RecreatePod` 或 `InPlaceIfPossible` |
| `maxUnavailable` | intstr.IntOrString——最大不可用 Pod 数（默认：1） |
| `maxSurge` | intstr.IntOrString——更新期间最大额外 Pod 数（默认：0） |
| `partition` | intstr.IntOrString——更新序号 >= partition 的 Pod |
| `inPlaceUpdateStrategy` | *InPlaceUpdateStrategy——原地更新配置 |

### InPlaceUpdateStrategy

| 字段 | 说明 |
|-------|------|
| `gracePeriodSeconds` | *int32——强制更新前的等待时间 |

## RestartPolicyConfig

配置位置为 `spec.roles[].leaderWorkerPattern.restartPolicyConfig` 或
`spec.roles[].customComponentsPattern.restartPolicyConfig`。

| 字段 | 说明 |
| ----- | ----------- |
| `type` | RestartPolicyType——`None` 或 `RecreateRoleInstanceOnPodRestart`（多 Pod pattern 的默认值） |
| `activateAfter` | string——`Ready`（默认）或 `Created`；控制原生 RoleInstance 重启触发条件何时生效 |
| `baseDelaySeconds` | *int32——指数退避基础延迟（秒）；最小值：0，默认：30 |
| `maxDelaySeconds` | *int32——最大退避延迟（秒）；最小值：0，必须 >= `baseDelaySeconds`，默认：600 |
| `maxGroupRestarts` | *int32——每个 RoleInstance 和拓扑/Pod 模板 revision 允许的自动整实例重建上限；最小值：0，未设置：无限。`0` 会在第一次符合条件的故障时停止恢复。要求显式 `type: RecreateRoleInstanceOnPodRestart`；仅支持原生 RoleInstanceSet 工作负载 |

`activateAfter`、退避延迟和 `maxGroupRestarts` 适用于原生 RoleInstanceSet 工作负载，
不适用于由 Deployment、StatefulSet 或 LeaderWorkerSet 支撑的工作负载。

> **兼容性**：这些设置仅存在于 v1alpha2。通过 v1alpha1 写入 spec 会丢弃启用、退避
> 和预算设置；预算被省略表示无限恢复。请通过 v1alpha2 管理带预算的工作负载。

### RoleInstance 预算状态

| 字段 | 说明 |
| ----- | ----------- |
| `status.groupRestartCount` | int32——当前预算 revision 已接受的整实例重建数；Ready 或静默期后不会重置 |
| `status.groupRestartRevision` | string——不透明的预算 revision，标识组件拓扑和 Pod 模板，包括规模 |
| `status.restartBudgetExhausted` | bool——预算已耗尽；自动 Pod 创建和更新被抑制，直到显式恢复或出现新的拓扑/Pod 模板 revision |

示例、耗尽行为、恢复和配置变化语义请参见
[有界组恢复](/docs/features/failure-handling#bounded-group-recovery)。

## RestartPolicyType

| 值 | 说明 |
|-------|------|
| `None` | 不自动重启 |
| `RecreateRoleInstanceOnPodRestart` | 只重建该角色实例 |

原生 RoleInstance 启用时机、波次范围的 `Restarting` 保护语义、后端支持以及升级/发布
注意事项，请参见[故障处理](/docs/features/failure-handling)。

## ScalingAdapter

| 字段 | 说明 |
|-------|------|
| `enable` | bool——启用自动伸缩（默认：false） |
| `labels` | map[string]string——附加到 RBGSA 的标签 |

## EngineRuntime

| 字段 | 说明 |
|-------|------|
| `profileName` | string——ClusterEngineRuntimeProfile 名称（必填） |
| `component` | string——该引用作用于角色 pattern 中的唯一组件：leaderWorkerPattern 下为 `leader` 或 `worker`；customComponentsPattern 下为已声明的组件名；standalonePattern 下为角色自身名称（其他名称是渲染错误）。缺失时，fragments（以及旧式 `containers` 合并）会投递到 pattern 的默认组件集合——leaderWorkerPattern 下只有 leader，customComponentsPattern 下是每个已声明组件，standalonePattern 下是唯一的角色名组件。只要设置 `targetContainers` 就必填，standalonePattern 例外：不带 component 且携带 `targetContainers` 的引用会作用于角色自身名称 |
| `targetContainers` | []EngineRuntimeTargetContainer——该引用涉及的每个容器一个条目：条目的 `name` 表示同意 profile 的 `containerPatches` 作用于该容器，也是条目自身 `extraPatches` 的地址（需要 `component`；重复名称会在写入时被 map list 拒绝） |
| `containers` | []Container——旧式：角色提供的 env/args 追加到引用组件范围内由 profile 声明的容器；已被 `targetContainers[].extraPatches` 取代 |
| `injectContainers` | []string——无效字段：接受但被忽略，无读取方；将在下一个 API 版本边界移除 |

### EngineRuntimeTargetContainer

| 字段 | 说明 |
|-------|------|
| `name` | string——该条目标识的已渲染容器（必填）：可以是角色声明或 profile 声明的容器，也包括 init 容器。列出名称即唯一开关——它既同意 profile 的 patch 作用于该容器，*也*决定该条目 `extraPatches` 的落点。如果角色自身模板也声明了该名称，则解析为角色拥有的容器；如果名称只由其他引用或 profile 注入，则是渲染错误 |
| `extraPatches` | []ContainerPatch——角色针对该条目容器的 RFC 6902 patch 规则，按列表顺序应用在 profile 的 `containerPatches` 之后——任意索引下的全部五个根路径；角色写入的内容会落在其写入位置。可选，1–32 项 |

## RoleBasedGroupStatus

| 字段 | 说明 |
|-------|------|
| `observedGeneration` | int64——控制器观察到的 generation |
| `conditions` | []Condition——标准 conditions |
| `roleStatuses` | []RoleStatus——每个角色的状态 |

### RoleStatus

| 字段 | 说明 |
|-------|------|
| `name` | string——角色名 |
| `replicas` | int32——期望副本数 |
| `readyReplicas` | int32——Ready 副本数 |

## RoleBasedGroupScalingAdapter（RBGSA）

| 字段 | 说明 |
|-------|------|
| `apiVersion` | `workloads.x-k8s.io/v1alpha2` |
| `kind` | `RoleBasedGroupScalingAdapter` |
| `metadata` | 标准 Kubernetes 元数据 |
| `spec` | ScalingAdapterSpec |
| `status` | ScalingAdapterStatus |

### ScalingAdapterSpec

| 字段 | 说明 |
|-------|------|
| `scaleTargetRef` | ScaleTargetRef——引用 RBG 和角色 |

### ScaleTargetRef

| 字段 | 说明 |
|-------|------|
| `name` | string——RoleBasedGroup 名称 |
| `role` | string——要扩缩容的角色名 |

### ScalingAdapterStatus

| 字段 | 说明 |
|-------|------|
| `replicas` | int32——期望副本数 |
| `readyReplicas` | int32——Ready 副本数 |
| `selector` | string——Pod 选择器字符串 |

## CoordinatedPolicy

| 字段 | 说明 |
|-------|------|
| `apiVersion` | `workloads.x-k8s.io/v1alpha2` |
| `kind` | `CoordinatedPolicy` |
| `metadata` | 标准 Kubernetes 元数据 |
| `spec` | CoordinatedPolicySpec |

### CoordinatedPolicySpec

| 字段 | 说明 |
|-------|------|
| `policies` | []PolicySpec——协同策略列表 |

### PolicySpec

| 字段 | 说明 |
|-------|------|
| `name` | string——策略标识 |
| `roles` | []string——要协同的角色名 |
| `strategy` | CoordinationStrategy——策略配置 |

### CoordinationStrategy

| 字段 | 说明 |
|-------|------|
| `rollingUpdate` | *RollingUpdateCoordination——协同滚动更新 |
| `scaling` | *ScalingCoordination——协同扩缩容 |
| `scheduling` | *SchedulingCoordination——协同调度，包括 gang 调度 |

### RollingUpdateCoordination

| 字段 | 说明 |
|-------|------|
| `maxSkew` | intstr.IntOrString——最大进度差异，可为绝对数或百分比 |
| `partition` | intstr.IntOrString——更新分区边界 |
| `maxUnavailable` | intstr.IntOrString——所有角色合计最大不可用数，可为绝对数或百分比 |

### ScalingCoordination

| 字段 | 说明 |
|-------|------|
| `maxSkew` | intstr.IntOrString——最大扩缩容进度差异，可为绝对数或百分比 |
| `progression` | ProgressionType——`OrderScheduled` 或 `OrderReady` |

## ClusterEngineRuntimeProfile

| 字段 | 说明 |
|-------|------|
| `apiVersion` | `workloads.x-k8s.io/v1alpha2` |
| `kind` | `ClusterEngineRuntimeProfile` |
| `metadata` | 标准 Kubernetes 元数据（cluster-scoped） |
| `spec` | EngineRuntimeProfileSpec |

### EngineRuntimeProfileSpec

| 字段 | 说明 |
|-------|------|
| `updateStrategy` | UpdateStrategy——`NoUpdate` 或 `RollingUpdate`。**已弃用**：接受但从未使用；不可变性移除了它本应管理的面，该字段将在下一个 API 版本边界与 `injectContainers` 一起移除（见 [Profile 可变性](/docs/features/engine-runtime#profile-mutability)） |
| `initContainers` | []Container——要注入的 init 容器 |
| `containers` | []Container——要注入的 sidecar 容器 |
| `volumes` | []Volume——要注入的卷 |
| `containerPatches` | []ContainerPatch——profile 侧 patch 列表：无 target 的有序条目，会在引用方 `engineRuntimes[]` 条目列出的每个 `targetContainers` 地址按列表顺序触发。Profile 侧条目只能作用于 `/env`、`/volumeMounts` 和 `/command/0`；`/args`、`/command/<i>`（`i > 0`）和 `/securityContext/capabilities/add` 是仅角色侧可用的根路径，profile 侧条目作用于它们时是归属于 profile 的渲染错误。可选，1–32 项。会带相同标记镜像到 v1alpha1 |

### EngineRuntimeProfileStatus

由控制器维护，用于引用跟踪（展示和检测面；渲染从不读取它，强制执行仍由准入
Webhook 负责）：

| 字段 | 说明 |
|-------|------|
| `referenceCount` | int32——活跃引用数量（RoleBasedGroup 和 RoleBasedGroupSet group template），作为 `REFERENCES` 打印列展示 |
| `referencedGeneration` | int64——profile 开始被引用时的 `metadata.generation`，记录于 none-to-referenced 转换；被引用期间从不刷新，最后一个引用离开时清空 |
| `conditions` | []Condition——携带 `Frozen` condition：被引用时为 `True`，reason 为 `Referenced`；当 `metadata.generation` 不再匹配 `referencedGeneration` 时翻转为 reason `SpecChangedWhileReferenced`（说明自基线记录以来 spec 变化：一次绕过写入，或控制器未观察到的零引用窗口内的合法编辑） |

### ContainerPatch

| 字段 | 说明 |
|-------|------|
| `jsonPatch` | ContainerJSONPatch——RFC 6902 格式。必须且只能设置一个 patch 字段；当前 `jsonPatch` 是唯一格式，未来格式会作为兄弟字段加入 |

### ContainerJSONPatch

| 字段 | 说明 |
|-------|------|
| `op` | string——patch 操作；只接受 `add` |
| `path` | string——RFC 6901 指针，相对目标容器。必须是 `/command`、`/args`、`/env`、`/volumeMounts` 或 `/securityContext/capabilities/add` 下的元素指针 |
| `value` | object——与路径元素形状匹配的原始 JSON：`/command`、`/args` 和 capability 元素为字符串；`/env` 为 corev1 EnvVar 对象；`/volumeMounts` 为 corev1 VolumeMount 对象 |

操作按列表顺序应用（后续操作能看到先前操作的变更；`add /command/0` 是头插，
所以多元素前置插入要按反序写入）。同名 env 条目按位置解析、最后写入优先：角色
侧追加现有名称是覆盖动作；如果目标已携带某名称，profile 侧条目必须通过 `/env/0`
默认放在其前；profile 侧对角色拥有的名称执行 `-` 追加是渲染错误。

## RoleInstanceSet

`RoleInstanceSet` 是 RBG 为单个角色创建的原生工作负载。

| 字段 | 说明 |
|---|---|
| `spec.replicas` | 期望的 RoleInstance 数量。 |
| `spec.roleInstanceTemplate` | 创建每个 RoleInstance 的模板。 |
| `spec.selector` | 标识 set 内 RoleInstance 的标签选择器。 |
| `spec.minReadySeconds` | 新 RoleInstance 被计入可用前必须保持 Ready 的最短时间。 |
| `spec.podManagementPolicy` | `OrderedReady` 或 `Parallel`。 |
| `spec.updateStrategy` | 滚动更新策略，包括 maxUnavailable、maxSurge、partition 和原地更新设置。 |
| `spec.scaleStrategy` | 扩容和缩容策略。 |
| `spec.revisionHistoryLimit` | 保留的最大控制器 revision 数。 |
| `spec.lifecycle` | 应用到 RoleInstance 的生命周期 hook。 |

重要的 `status` 字段：

| 字段 | 说明 |
|---|---|
| `replicas`, `readyReplicas`, `availableReplicas`, `updatedReplicas`, `updatedReadyReplicas`, `currentReplicas` | RBG status 和 CLI 使用的副本计数。 |
| `currentRevision`, `updateRevision`, `expectedUpdatedReplicas` | 发布目标和进度。 |
| `rolloutReplacementState` | 内部早期回滚状态；见下文。 |
| `conditions` | 标准 conditions。 |

## RoleInstance

`RoleInstance` 表示某个角色的一个推理实例。

| 字段 | 说明 |
|---|---|
| `spec.components` | 受管组件组及其 Pod 模板。 |
| `spec.readinessGates` | 实例 Ready 前评估的额外 readiness gate。 |
| `spec.readyPolicy` | 聚合组件 readiness 的策略。 |
| `spec.restartPolicy` | 已弃用的重启策略字段；请使用 `restartPolicyConfig`。 |
| `spec.restartPolicyConfig` | 重启类型、启用时机、退避和有界组恢复设置。 |

重要的 `status` 字段：

| 字段 | 说明 |
|---|---|
| `phase` | 当前生命周期阶段。 |
| `componentStatuses` | 每个组件的状态和 conditions。 |
| `restartCount`, `lastRestartTime` | 重启历史。 |
| `groupRestartCount`, `groupRestartRevision`, `restartBudgetExhausted` | 有界组恢复状态。 |
| `inPlaceUpdateContainerBaselines` | 用于原地更新的基线。 |
| `conditions` | 标准 conditions，包括 `RoleInstanceReady`。 |

## RoleBasedGroupSet

`RoleBasedGroupSet` 管理由同一模板创建的多个 RoleBasedGroup。

| 字段 | 说明 |
|---|---|
| `spec.replicas` | 生成的 RoleBasedGroup 数量。 |
| `spec.groupTemplate` | 创建每个子 RoleBasedGroup 的模板。 |
| `spec.rolloutStrategy` | Set 级发布策略。 |
| `status.replicas`, `readyReplicas`, `updatedReplicas`, `updatedReadyReplicas`, `currentReplicas` | Set 级计数。 |
| `status.currentRevision`, `updateRevision`, `expectedUpdatedReplicas` | Set 级发布目标和进度。 |

## RoleBasedGroupWarmup

`RoleBasedGroupWarmup` 在承接流量前预热引擎运行时。

| 字段 | 说明 |
|---|---|
| `spec.paused` | 暂停预热执行。 |
| `spec.targetRoleBasedGroup` | 目标 RoleBasedGroup。 |
| `spec.targetNodes` | 要预热的节点。 |
| `spec.policies` | 预热策略，包括自定义动作。 |
| `spec.tolerations` | 预热 Job 使用的 Pod toleration。 |
| `status.phase`, `active`, `desired`, `succeeded`, `failed` | 执行状态。 |
| `status.conditions`, `customizedActionResults` | Condition 和动作结果。 |

## RoleInstanceSet 回滚恢复

`status.rolloutReplacementState` 由控制器在早期回滚（A → B → A）期间管理。它在
基础实例被替换时，跨控制器重启保留已有的 surge 实例。

| 字段 | 说明 |
|-------|------|
| `updateRevision` | 替代对象的目标 revision |
| `replicas` | 持久化替代意图时记录的排他上界位置 |
| `partition` | 持久化替代意图时记录的包含下界位置 |

当 maxSurge 为正时，控制器会在替换基础实例前持久化该状态，并等待缓存观察到写入后
再继续调和。当当前更新范围内的所有基础成员都存在、在目标 revision 上 Ready、未
Terminating，且已观察到其当前 generation 时，控制器清除该状态。

保存的位置边界不是稳定的成员身份：填补空位可能把不同成员移动到同一位置。因此完成
检查会保守地检查整个当前更新范围，而不限制在保存的边界内。无需额外 API 字段。扩容
或降低 partition 可能为新符合条件的成员保留 surge，即使原始替代对象已经恢复。

不同的目标 revision 会使先前状态失效。空的当前更新范围会结束保护；该范围之外的成员
不再阻塞它。暂停和恢复保留未完成保护。缩容后，先前的基础实例可能临时充当 surge，
直到当前范围 Ready。

RoleInstanceSet CRD 应与控制器一起更新。如果无法持久化替代意图，控制器发出
Warning 事件并在不替换实例的情况下重试；过时 CRD 可能已裁剪掉新字段。maxSurge=0
时没有需要保护的 surge，因此替换不需要该状态，并且旧 CRD 下仍然可行。

## Condition 类型

| Condition | 说明 |
|-----------|------|
| `Ready` | RBG 可用（最小副本数 Ready） |
| `Progressing` | RBG 正在创建或修改 Pod |
| `RollingUpdateInProgress` | 滚动更新进行中 |
| `RestartInProgress` | 重启进行中 |

## 注解

### Gang 调度注解

| 注解 | 说明 |
|------------|-------------|
| `rbg.workloads.x-k8s.io/group-gang-scheduling` | 启用 gang 调度 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-timeout` | 超时秒数（scheduler-plugins） |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-queue` | Volcano 队列名 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-priority` | Volcano 优先级类 |

## 标签

控制器会自动添加以下标签：

| 标签 | 说明 |
|-------|------|
| `rbg.workloads.x-k8s.io/group-name` | RoleBasedGroup 名称 |
| `rbg.workloads.x-k8s.io/role-name` | 角色名 |
| `rbg.workloads.x-k8s.io/role-instance-index` | RoleInstance 序号索引 |

完整参考请见[标签、注解与环境变量](/docs/reference/variables)。
