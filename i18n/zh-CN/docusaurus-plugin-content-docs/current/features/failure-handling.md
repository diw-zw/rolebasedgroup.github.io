---
id: failure-handling
title: 故障处理
---

# 故障处理

RBG 支持 `None` 和 `RecreateRoleInstanceOnPodRestart`。对于重建策略，
`restartPolicyConfig.activateAfter` 决定其触发条件何时启用。

![failure-handling](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/failure-handling.png)

## 重启策略类型

| 策略 | 说明 |
|------|------|
| `None` | 不执行自动重启动作，依赖默认的 Pod 重启行为。失败 Pod 通过常规调和被替换。 |
| `RecreateRoleInstanceOnPodRestart` | 当成员失败、意外重启或在终止过程中丢失时，重建整个角色实例。`activateAfter` 决定该行为是在实例首次 Ready 之前还是之后开始生效。 |

### 触发条件

`RecreateRoleInstanceOnPodRestart` 在以下任一情况下重建实例：

- 期望成员 Pod 处于 **Terminating** 状态；
- Pod 处于 **Failed** 阶段；
- 发生了不属于原地更新豁免和已记录重启额度的**容器重启**。

**仅 Succeeded 阶段不会触发重建。** 如果期望成员被观察到带有
`deletionTimestamp`，则无论阶段如何都可触发重建，包括 Succeeded。因缩容被移除
（序号超出期望组件规模）的成员不是期望成员。

Terminating 成员是驱逐之后最早的信号：如果节点不可达，Pod 会保持 Terminating，
直到节点恢复、Node 对象被删除、应用 out-of-service 污点、被强制删除，或在此之前
已出现同名替代 Pod。从未被观察到 Terminating 就消失的成员（强制删除、PodGC、
控制器停机）不属于该触发条件的覆盖范围；缺失或未观察到的终止处理推迟到
[#562](https://github.com/sgl-project/rbg/issues/562)。

发布保护（`currentRevision` 尚未等于 `updateRevision`）会阻止重建；控制器尚未
观察到的 generation 同样会阻止重建。当 `activateAfter: Ready` 时，规格变更会使
上一代 generation 的 Ready 锁存失效。仅 Pending 或 NotReady 不是触发条件；
NotReady 超时推迟到 [#380](https://github.com/sgl-project/rbg/issues/380)。
Init 容器和原生 sidecar 的重启不计入。Pod 的 `InPlaceUpdateReady` 条件为 False
时，该 Pod 不参与容器重启检测；这不是仅豁免已被基线证明为预期的重启。其他情况下，
已记录的原地更新基线允许预期重启。Failed 阶段和期望成员删除会在该豁免**之前**
被检查，并仍是触发条件。

### 启用时机：`activateAfter`

| 值 | 含义 |
|----|------|
| `Ready`（默认） | 实例在当前 generation 达到 Ready 后启用触发条件。创建和扩容仍保持保护。 |
| `Created` | 实例一存在就启用触发条件，因此也覆盖实例首次 Ready 之前的故障。 |

稳定性事实会持久化为 `status.lastReadyGeneration`。若改为以实时
`RoleInstanceReady` 条件作为门控，则语义并不可靠：status 在扩容之后写入，故障
可能先于重启信号可见将条件翻转为 False，此后该策略将永远不会再触发。`Ready`
门控还保留现有的当前 Ready 和近期重启旁路，但受 generation 与 revision 保护
约束。

**在任一启用模式下，若替代实例在 Ready 之前再次失败，也会再次被恢复。**
`Restarting` 保护只作用于一次重建波次：它仅在重启前的 Pod 仍在删除时阻止触发。
当这些 Pod 全部消失后，波次完成，保护释放，下一次故障会开启新的整实例重建，
并受指数退避约束（[#563](https://github.com/sgl-project/rbg/issues/563)）。在默认
`Ready` 启用模式下，这通过已锁存的 `lastReadyGeneration` 和近期重启旁路生效；
在 `Created` 模式下，从实例创建开始生效。精确释放点适用于内存中的波次标记；
若控制器在波次中途重启，持久化回退会使用秒级粒度的创建时间戳，可能对同一秒内
重启前的 Pod 过早释放保护，最多允许一次额外的、受退避约束的重建。

`activateAfter` 由原生 RoleInstanceSet 工作负载支持。由 LeaderWorkerSet 支撑的
角色保持原有策略；其行为本身已经不受门控约束（LWS 在 `ContainerRestarted` 或
`PodDeleted` 时重建组，没有启动或 Ready 门控），且内置的 LWS v0.7 适配器没有
可表达该区别的字段。StatefulSet 和 Deployment 角色没有实例级重建路径。

**删除单个成员现在会重建整个 RoleInstance。** 这是该策略的预期语义——多 rank
工作负载的成员在启动时会一次性确定成员关系，因此原地替换一个 rank 并不能恢复
工作负载——并且与 LeaderWorkerSet 一致。对故障不应影响主工作负载的辅助组件，
请使用 `restart-trigger-policy: Ignore` 注解。

两个已提供服务的 RBG API 都接受现有重启策略，但**只有 v1alpha2 能表达
`activateAfter`**，位置是 pattern 中的 `restartPolicyConfig`。v1alpha1 只有
`spec.roles[].restartPolicy`。通过 v1alpha1 GET 会在响应中省略 `activateAfter`；
这既不会丢弃已持久化配置，也不会改变运行行为。通过 v1alpha1 进行
read-modify-write 会丢弃该设置并解析为默认 `Ready`，与当前对退避延迟的处理
一致。请使用 v1alpha2 保留这些设置。

## 配置

在 pattern（`leaderWorkerPattern` 或 `customComponentsPattern`）上设置
`restartPolicyConfig` 字段。`standalonePattern` 没有重启策略字段——它始终为
`None`（单 Pod 场景下，重建实例等同于正常替换 Pod）。

`restartPolicyConfig` 是包含以下字段的对象：

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `type` | string | `RecreateRoleInstanceOnPodRestart` | 重启策略类型：`None` 或 `RecreateRoleInstanceOnPodRestart`。 |
| `activateAfter` | string | `Ready` | 重建触发条件的启用时机：`Ready` 或 `Created`。省略时保持默认值。 |
| `baseDelaySeconds` | int | `30` | 重启尝试之间指数退避的基础延迟（秒）。与 `maxDelaySeconds: 0` 一起设为 `0` 可完全禁用退避。 |
| `maxDelaySeconds` | int | `600` | 指数退避延迟的上限（秒）。 |

### 已弃用的 `restartPolicy` 字段

pattern 也接受已弃用的 `restartPolicy` 字符串字段。这是 v0.7.0 在引入退避配置
之前的格式。为让为 v0.7.0 编写的工作负载继续可用，该字段仍被支持：

1. 如果设置了 `restartPolicyConfig.type`，则使用它。
2. 否则，如果设置了 `restartPolicy`，则使用其值。
3. 否则应用 pattern 默认值（`RecreateRoleInstanceOnPodRestart`）。

两个字段在运行时解析——控制器和转换 Webhook 始终按上述优先级读取它们，且不会
修改已存储对象。新工作负载应只设置 `restartPolicyConfig`。

### 升级

- **从 v0.7.0 升级**：无需操作。`restartPolicy` 的线上格式未变。
- **从 v0.8.0-alpha.3 / v0.8.0-alpha.4 升级**：这两个预发布版本的发布镜像曾短暂
  将 `restartPolicy` 定义为*对象*而不是字符串。v0.8.0+ 控制器已无法解码该格式——
  只要遗留一个旧格式对象，新控制器就无法列出该资源类型，而不仅是无法处理该对象。
  这两个版本不受支持，不应使用。如果已部署，请删除所有受影响对象
  （`RoleBasedGroup`、`RoleBasedGroupSet`、`RoleInstance`、`RoleInstanceSet`），
  并用 v0.8.0+ 重新创建。
- **序列化模板兼容性**：除非显式设置，`activateAfter` 会被省略；其 `Ready` 默认值
  在运行时解析，而不是通过 CRD default 物化。仅涉及 status 的 Ready 锁存不参与
  哈希。这样可以避免仅由升级引起的模板变更、默认值物化和发布；但**不**避免运行
  行为变化：默认重建策略有意获得 Ready 锁存和 Terminating 成员触发。
- **设置或修改 `activateAfter`**：会改变序列化的 RoleInstance 模板，并可能发布
  该角色。在 `RecreatePod` 下，即使之前字段被省略、现在显式设为 `Ready`，也可能
  删除并重建每个 RoleInstance 及其所有 Pod。在 `InPlaceIfPossible` 下，仅策略
  变更会原地更新 RoleInstance 规格，不重启 Pod。
- **升级时存在 Terminating 成员**：如果新控制器启动时，一个 Ready 实例已经有
  Terminating 的期望成员（例如节点排水期间），第一次调和就可能重建它。已卡在
  NotReady 且没有 Ready 锁存的现有实例不会被自动拯救：请手动删除
  **RoleInstance**，而不只是一个 Pod。`status.lastReadyGeneration` 只有观察到
  Ready 后才开始锁存。
- **旧写入方与控制器回滚**：v1alpha1 read-modify-write 会丢弃 `activateAfter`
  （如同当前丢弃退避延迟）。回滚后的控制器或其他旧写入方在写入对象/模板时也可能
  丢弃它。仅回滚二进制不会重写已持久化对象，但后续写入丢失已序列化字段会改变
  模板并可能再次发布角色，在 `RecreatePod` 下重建所有 Pod。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: restart-policy-demo
spec:
  roles:
    # leaderWorkerPattern 工作角色 - Pod 故障时重建实例（默认）
    - name: worker
      replicas: 3
      leaderWorkerPattern:
        size: 2
        restartPolicyConfig:
          type: RecreateRoleInstanceOnPodRestart
        template:
          spec:
            containers:
              - name: worker
                image: nginx:latest

    # 显式 None 的辅助角色 - 不执行重启动作
    - name: auxiliary
      replicas: 1
      leaderWorkerPattern:
        size: 2
        restartPolicyConfig:
          type: None
        template:
          spec:
            containers:
              - name: auxiliary
                image: nginx:latest

    # StandalonePattern - 无重启策略字段（始终 None）
    - name: monitor
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: monitor
                image: nginx:latest
```

## 指数退避

当解析后的重启策略类型为 `RecreateRoleInstanceOnPodRestart` 时，稳定窗口内由
崩溃触发的后续重建会被指数退避延迟：

- **第一次崩溃**：立即重建（无延迟）。
- **第二次崩溃**（稳定窗口内）：延迟 `baseDelaySeconds`。
- **后续每次崩溃**：延迟翻倍，并以 `maxDelaySeconds` 为上限。
- 公式：`delay = min(baseDelaySeconds * 2^(restartCount-1), maxDelaySeconds)`。

稳定窗口为 `max(maxDelaySeconds * 2, 10 minutes)`。如果实例保持稳定（无崩溃）
超过该窗口，`restartCount` 会重置为 0，下一次崩溃再次立即重建。

退避不会覆盖启用时机。`Restarting` 保护只吸收正在进行的重建波次中删除重启前
Pod 时产生的触发条件；该波次完成后，退避约束后续所有重建，包括 `Created` 模式
下 Ready 之前的故障（[#563](https://github.com/sgl-project/rbg/issues/563)）。

### 默认行为变化

> **注意**：在退避特性之前，Pod 崩溃总是立即触发重建。使用默认设置
> （`baseDelaySeconds: 30`、`maxDelaySeconds: 600`）时，稳定窗口内第二次及后续
> 崩溃现在会得到 30s→600s 的指数延迟。所有使用默认
> `RecreateRoleInstanceOnPodRestart` 策略的现有工作负载都会自动继承该行为。

### 禁用退避

要对符合条件的重建禁用退避延迟，请将 `baseDelaySeconds` 和 `maxDelaySeconds`
都设为 `0`。启用时机仍然生效，但没有任何延迟：反复失败的重建组（无论 Ready 前
还是 Ready 后）会被反复重建，节奏仅由每一波次的 Pod 删除和创建周期决定，
`RestartCount` 会无限增长。如果工作负载可能进入崩溃循环状态，请保持默认值：

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  baseDelaySeconds: 0
  maxDelaySeconds: 0
```

### 自定义退避配置

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  baseDelaySeconds: 10
  maxDelaySeconds: 120
```

在上述配置下：第一次崩溃立即重建，第二次延迟 10 秒，第三次 20 秒，第四次 40 秒，
第五次 80 秒，第六次及以后封顶为 120 秒。

> **注意**：`maxDelaySeconds` 必须大于等于 `baseDelaySeconds`（由准入时的 CEL
> 校验强制执行）。由于 `maxDelaySeconds` 默认为 600，如果将 `baseDelaySeconds`
> 设置为超过 600 但未显式设置 `maxDelaySeconds`，将被拒绝。如需超过 600 秒的
> 基础延迟，请将 `maxDelaySeconds` 设置为相同或更大的值。

## 有界组恢复 {#bounded-group-recovery}

配置预算之前，请同时升级 CRD、控制器和准入 Webhook。`RoleSpec` 上的 CRD CEL
以及现有 v1alpha2 准入 Webhook 会在 RoleBasedGroup 和 RoleBasedGroupSet 的
`leaderWorkerPattern` 与 `customComponentsPattern` 上，对新配置的预算强制执行
原生 RoleInstanceSet 后端约束。CRD CEL 还会校验显式策略类型和非负上限；后端
校验不只依赖 Webhook。

后端 CEL 规则是本版本新增的，而 Kubernetes 1.28 没有 CRD 校验 ratcheting，
因此它也适用于已存储对象的更新。如果较早的控制器在 Webhook 禁用情况下将带有
`maxGroupRestarts` 且非 RoleInstanceSet `role-workload-type` 的角色准入，那么
在移除预算之前，该角色的每次后续规格更新都会被拒绝。这样的预算从未被执行。
升级 CRD 之前，请找到这些角色并移除 `maxGroupRestarts`：

```bash
kubectl get rbg -A -o json | jq -r '.items[] | . as $g | .spec.roles[]
  | select(((.leaderWorkerPattern.restartPolicyConfig.maxGroupRestarts // .customComponentsPattern.restartPolicyConfig.maxGroupRestarts) != null)
      and ((.annotations["rbg.workloads.x-k8s.io/role-workload-type"] // "") | (. != "" and . != "workloads.x-k8s.io/v1alpha2/RoleInstanceSet")))
  | "\($g.metadata.namespace)/\($g.metadata.name) role=\(.name)"'
```

对 `rbgs`（RoleBasedGroupSet）使用 `.spec.groupTemplate.spec.roles[]` 运行相同
查询。

`maxGroupRestarts` 仅由 v1alpha2 支持，与 `activateAfter` 和退避延迟一样。
请通过 v1alpha2 配置预算。通过 v1alpha1 GET 会省略这些字段，但不会改变已持久化
对象。对 spec 进行 v1alpha1 read-modify-write 会丢弃它们：预算被省略表示无限
恢复，而不是沿用之前的上限。不要使用 v1alpha1 spec 写入管理带预算的工作负载。
该兼容边界由转换测试和真实 API Server 转换路径覆盖。

对于原生 RoleInstanceSet 工作负载，请在 `leaderWorkerPattern` 或
`customComponentsPattern` 上设置 `restartPolicyConfig.maxGroupRestarts`（或直接
在受管 RoleInstance 的 `spec.restartPolicyConfig` 上设置）：

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  activateAfter: Created
  maxGroupRestarts: 2
```

可选的非负上限适用于任一启用设置下的原生
`RecreateRoleInstanceOnPodRestart` 策略。设置预算时必须显式指定 `type`。
`None` 以及由 LeaderWorkerSet、Deployment、StatefulSet 支撑的工作负载不支持
预算。未设置上限表示保持无限自动恢复。`0` 允许健康的初始创建，但在第一次符合
条件的故障时停止恢复；`2` 允许正好两次被接受的整组重建，然后在下一次符合条件的
故障时停止。被忽略的组件不能触发预算耗尽，但如果其他成员触发耗尽，它们会随完整
组一起终止。

### 持久化计数与耗尽

预算以 RoleInstance UID 和组件拓扑/Pod 模板 revision 为单位。RI status 包含
`groupRestartCount`、`groupRestartRevision` 和 `restartBudgetExhausted`。
预算 revision 将现有 RI revision 调和器选择的 ControllerRevision 名称与按组件名
排序的规模摘要结合。它不会再次哈希当前二进制对 Pod 模板的序列化：语义 revision
匹配使所选名称在仅序列化变化的升级中保持稳定，而真实模板变化会选择新名称，
规模变化会改变规模摘要。所选 revision 会直接传入预算处理，而不是从可能滞后的
`status.updateRevision` 推断。

**从 v0.9.0-alpha.5 或更早构建升级。** 这些构建将 `groupRestartRevision` 存储
为组件 JSON 的裸 SHA-256 摘要。新控制器在第一次预算调和时会将这样的值原地重新
标记为当前标识。重新标记会保留 `groupRestartCount`、`restartBudgetExhausted`、
conditions、保留的 Pod 和任何恢复请求；它不被视为拓扑变化，因此升级既不会授予
新预算，也不会在没有 `recover=true` 的情况下释放已耗尽的组。升级后的真实拓扑
变化照常重置预算。如果旧控制器被替换时尚未调和某次拓扑变化，该变化会被归因到
重新标记后的 revision；它不会释放耗尽状态，因此请显式恢复这样的组。

只有在乐观 status compare-and-swap（CAS）提交**之前**，被接受的重建才会消耗一次
持久化尝试，且这一消耗发生在任何 Pod 删除之前。发生冲突或未提交的尝试、重试和
被抑制的触发条件不消耗预算。丢失 API 响应不会撤销已提交的增量：重试使用已持久化
计数。持久化计数与用于退避、会随静默期重置的 `restartCount` 相互独立。在同一
revision 内，Ready 状态变化、静默期、策略编辑以及上限编辑/移除都不会重置它。
当预算耗尽时，耗尽状态优先于重启退避。

### 预算调和期间的 API 读取

普通的 Scale-to-Update 通道共享一次新的预算观察，范围限定为该次调和以及 RI UID、
generation 和所选 revision。直接 Update 调用仍会各自执行预算检查。健康且已达上限
的组使用已列出的 active 和 inactive Pod，仅用于判断某个故障是否需要无缓存的成员
列表复查；计数和耗尽仍需要实时确认。已保留或正在删除的 Pod 在稳定的耗尽轮询中
不会产生逐 Pod 的 finalizer 检查 GET。最终 status 写入读取、重启接受检查和权威
空列表恢复屏障不会被移除。没有跨调和预算缓存，30 秒安全兜底也没有变化。恢复
drain 和 finalizer 释放同样会对已处于 Terminating 或从未携带预算 finalizer 的
实时列出 Pod 跳过逐 Pod 读取。

Informer 快照可能滞后于新失败的 Pod。此时，健康且已达上限的 RI 会在由该 Pod
watch 事件触发的调和中标记耗尽，而不是当前这次调和。这只会延迟耗尽：被接受的
重建始终会根据实时状态重新验证，因此该滞后不会超支预算。

### 配置更新使用现有发布路径

`maxGroupRestarts`、`baseDelaySeconds` 和 `maxDelaySeconds` 的变化仍是
RoleInstanceSet 模板的一部分，并像其他模板变化一样遵循现有 revision/update 策略。
没有单独同步到现有 RoleInstance 的机制，也不会绕过 pause、partition、可用性或
生命周期控制。应用某个 revision 时，使用存储在该 revision 中的恢复配置。

发布可能替换 RI，替代对象拥有自己的预算。当 RI 原地更新时，仅策略、预算或退避
变化不会重置其当前拓扑预算，也不会清除耗尽状态。

### 规模变化会开启新预算，与 LWS 一致

组件规模及其派生的 Pod 模板标签参与预算 revision。修改组 `size` 会创建新的
拓扑/revision，并遵循现有 RoleInstanceSet 发布路径，每个新组都有新预算。这也
允许新的规模 revision 替换预算已耗尽的旧组；它不会原地重置旧 revision 的计数。
没有特殊的保留尺寸标识路径、成员标记或临时扩容协议。现有 pause、partition、
可用性、生命周期和 update strategy 控制继续约束发布。

修改组数量（`replicas`）不同：存活的实例保留其 UID、revision 和已消耗预算，
新创建的组从零开始。规模/配置发布本身不计为故障恢复尝试。

耗尽时，控制器会先在 RI 上获取内部
`rbg.workloads.x-k8s.io/group-restart-budget-cleanup` finalizer，**然后**才持久化
耗尽状态或保留/删除 Pod。健康的带预算 RI 不会获取该清理 finalizer。RI 报告
`Degraded=True`、reason `GroupRestartBudgetExceeded`，以及
`RoleInstanceReady=False`。控制器停止替代对象创建和原地更新，将相同 finalizer
加到**所有仍可接收它的受管 Pod**，然后请求删除完整组。已在删除中的 Pod 无法获取
新 finalizer。抑制状态持久化在 RI status 中，即使所有保留的 Pod 消失也能在
控制器重启后保留。已耗尽的调和会在重试 Pod 保留/删除前确保 RI cleanup owner
存在，但不清除耗尽后的恢复意图。在同一 RI 上修改或移除上限、调整退避**不会**
解冻它。通过 RoleInstanceSet 进行的配置变化遵循其正常发布规则，可能如上所述
替换 RI。

Finalizer 保留的是 Pod **API 对象和 status**，不是运行中的容器。Kubelet 在
Kubernetes 1.27+ 的正常删除流程会将 Pod 转入终态并释放已调度资源（包括 GPU）；
控制器不会合成 Pod 阶段。原生 kubelet/CRI 日志是尽力而为的，**不**保证持续可
用。请将诊断信息导出到外部日志系统。

### 显式恢复与生命周期清理

排查并修复故障后，请给 **RoleInstance** 添加注解，而不是 RBG、RoleInstanceSet
或 Pod：

```bash
kubectl annotate roleinstance <instance-name> -n <namespace> \
  rbg.workloads.x-k8s.io/recover=true --overwrite
```

在 `spec.roles[].annotations` 中，该注解不会请求恢复，控制器也不会从那里复制它
到角色工作负载。它仍像其他角色注解一样是角色的一部分，因此在那里添加或移除会
创建新的 RoleBasedGroup revision。

只有精确值 `true` 才请求恢复。对于预算未耗尽且受预算管理的 RI，它会在下一次
调和时被移除；在记录耗尽之前也会防御性移除过期意图，因此恢复必须在之后请求。
恢复会先重试未完成的终止，再仅释放该组 Pod 的预算 finalizer。抑制状态、计数和
恢复注解会一直保留，直到权威 API 读取发现没有旧的受管 Pod 对象。成功的 Delete
请求或已过宽限期本身并不代表完成。其他 finalizer 可无限期阻塞恢复，RBG 永远
不会移除它们。

当显式恢复或已耗尽拓扑 revision 变化在该屏障等待时，`Degraded=True` 保持 reason
`GroupRestartBudgetExceeded`，其 message 基于删除/finalizer 释放尝试后的权威剩余
Pod 列表报告还有多少旧受管 Pod 对象。等待 message 只在该数量变化时变化，不会随
时间变化。通用 status 重算会在读写之间保留它。`RoleInstanceReady` 保持 False，
reason 为 `GroupRestartBudgetExceeded`；等待不会重新定义 Ready，也不会新增 API
字段。

只有通过该屏障后，控制器才提交 status 重置：清除抑制、持久化计数和退避跟踪，
移除 RI 预算 finalizer 并消费恢复注解，从而允许新组。失败或崩溃会通过遗留 RI
finalizer 和/或恢复注解重试。如果 status 重置已经提交，清理会继续执行而不会
再次重置预算。这可以防止旧组的 Terminating 成员立即对新预算计费或将其耗尽。
恢复与 Ready 无关；已耗尽的组不需要、也不能被要求先变 Ready 才允许恢复。

直接更新已耗尽的 RI 时，新的拓扑/Pod 模板 revision（包括规模变化）具有相同的
旧组退出屏障，以及先重置 status 再释放 finalizer 的顺序。遗留清理意图保持可
重试。RoleInstanceSet 发布替换则遵循下文的 teardown 清理。仅修改上限或策略不会
改变预算 revision。

对于未耗尽的 RI，拓扑 revision 变化会立即重置 `groupRestartRevision`、
`groupRestartCount`（归零）、`restartBudgetExhausted`（设为 false）和
`Degraded`。它保留 `Restarting`、`restartCount`、`lastRestartTime` 以及任何内存
中的重建波次。预算重置不等待该波次完成：现有
[#573](https://github.com/sgl-project/rbg/pull/573) 保护仍会吸收旧波次自身的
Terminating 触发条件，直到其原始 Pod UID 消失。

删除 RI、选择它进行发布替换或缩容都是 **teardown**，不是恢复。RI cleanup
finalizer 会让清理保持可重试，直到其所有受管 Pod 的预算 finalizer 都被移除。
Teardown 不会计入另一次重启，不会作为恢复副作用清除计数，也不会创建新组。
其他 RI 副本保持独立并继续正常调和。

保留早期实现版本 cleanup owner 的健康 RI，会先持有 Pod 预算 finalizer，再移除
RI 预算 finalizer。清理会保留所有外部 RI 和 Pod finalizer。

Pod finalizer 获取仅限于仍由原始 RI 控制、且匹配其当前成员选择器的 Pod。如果
运维人员修改 Pod 标签或移除 owner reference，RBG 不再管理该 Pod；外部清理由
运维人员负责。预算 finalizer 永远不会授予对外部 Pod 或同名替代 Pod 的控制权。

带预算的被接受重建只有在计数 status 事务成功后，才会在 `ReCreateInstance` 事件
中带上策略、触发 Pod 和实时验证的 reason。被延迟、拒绝和重复的预算尝试不会再次
发出 accepted-rebuild 事件。无预算时的行为不变。

耗尽 status CAS 成功后，控制器会发出 Warning `GroupRestartBudgetExceeded`，带上
实时触发 Pod、reason、计数和上限。耗尽状态从 true 成功重置为 false 后，控制器
会针对显式恢复或新的拓扑 revision 发出 Normal `GroupRestartBudgetRecovered`。
重试轮询不会重复这些状态转换事件。事件是尽力而为的，跨崩溃或 API 响应丢失不
保证 exactly-once。

### 控制器降级前置条件

在任何 RoleInstance 或 Pod 仍带有
`rbg.workloads.x-k8s.io/group-restart-budget-cleanup` 时，不要回滚到不支持重启
预算的控制器。旧控制器无法释放该 finalizer，删除和缩容可能因此卡住。只有仍携带
它的 RI 和 Pod 需要在降级前清理/teardown；健康的从未耗尽和已完全恢复的 RI 不
需要强制 teardown。让当前控制器按上文说明释放任何遗留的健康 cleanup owner。
取消设置 `maxGroupRestarts` 不能替代验证清理是否完成。

对于仍有未完成 cleanup finalizer 的工作负载，降级前：

1. 保持预算感知控制器和当前 CRD 运行。
2. 将受影响的父工作负载缩容到零或删除它们，使其不能重新创建带预算的 RI。正常
   删除任何携带预算 finalizer 的直接受管 RI，让当前控制器完成 teardown 清理。
3. 验证每个受影响命名空间中的 RI 和 Pod 都没有预算 finalizer。手动改标签或脱离
   owner 的 Pod 需要运维人员按上文说明清理。
4. 在旧控制器下恢复副本之前，从源配置移除预算设置；只有清理完成后才降级。

该流程会 teardown 仍需要清理的工作负载；对它们来说这不是保留工作负载的降级。
不要盲目移除所有 finalizer；无关 finalizer 仍由各自 owner 控制。

在该控制器重新标记预算 revision 后回滚到 v0.9.0-alpha.5，会在相反方向重复
格式不匹配：alpha.5 会将自身裸摘要与重新标记后的值比较，并把每个带预算 RI 视为
拓扑变化。已消耗的预算会被重置，已耗尽的组会在没有 `recover=true` 的情况下释放：
其保留 Pod 被删除，组被重建。在这样的回滚前，请先从保留 Pod 收集所需信息。再次
升级会把 alpha.5 的值原地重新标记，而不会再次重置。

### 剩余恢复限制

预算不会新增缺失成员检测，也不会在退避期间保留瞬时删除信号；这些问题由
[#562](https://github.com/sgl-project/rbg/issues/562) 和
[#566](https://github.com/sgl-project/rbg/issues/566) 跟踪。带预算的重启复用
[#573](https://github.com/sgl-project/rbg/pull/573) 的波次保护和删除重试辅助
逻辑：保护在原始 Pod UID 消失时结束，不等待 Ready。没有引入额外的 Pod 账本。
NotReady 超时仍在范围之外
（[#380](https://github.com/sgl-project/rbg/issues/380)）。

## 将组件排除在重启策略触发之外

可以通过在 Pod 模板上设置注解，阻止特定 Pod 触发角色的重启策略。这适用于故障
不应影响主工作负载的辅助组件（例如监控、日志 sidecar）。该注解适用于任何部署
pattern（standalonePattern、leaderWorkerPattern 或 customComponentsPattern）。

在组件的 `template.metadata.annotations` 中设置
`rbg.workloads.x-k8s.io/restart-trigger-policy: "Ignore"`：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-demo
spec:
  roles:
    - name: engine
      replicas: 2
      customComponentsPattern:
        restartPolicyConfig:
          type: RecreateRoleInstanceOnPodRestart
        components:
          # 主推理组件 - Pod 故障会触发重启策略
          - name: inference
            size: 1
            template:
              spec:
                containers:
                  - name: inference
                    image: inference:latest

          # 监控 sidecar - Pod 故障不会触发重启策略
          - name: monitor
            size: 1
            template:
              metadata:
                annotations:
                  # 该组件 Pod 的重启/删除不会触发角色/RBG 重建
                  rbg.workloads.x-k8s.io/restart-trigger-policy: "Ignore"
              spec:
                containers:
                  - name: monitor
                    image: monitoring:latest
```

当组件 Pod 模板上的该注解精确等于 `"Ignore"` 时：

- 该组件 Pod 的故障、删除和容器重启不会**发起**实例重建。
- 其他组件仍可触发策略；由此产生的整实例重建也会删除并重建被忽略组件的 Pod。
- 省略值、`"Inherit"` 以及除精确 `"Ignore"` 以外的任何值都不会抑制发起。

## 使用场景

- **`RecreateRoleInstanceOnPodRestart`**：紧耦合工作负载，需要从普通容器意外重启、
  Failed Pod 或被观察到 Terminating 的期望成员中恢复整个实例；默认在 Ready 后
  启用。
- **`activateAfter: Created`**：首次 Ready 之前也需要恢复尝试的实例，例如启动可能
  失败后卡在 rendezvous 的角色。重复的 Ready 前故障会触发重复整实例重建，并受
  指数退避约束
  （[#563](https://github.com/sgl-project/rbg/issues/563)）。
- **None**：不影响主工作负载的监控/日志 sidecar。失败 Pod 逐个替换。
- **restart-trigger-policy: "Ignore"**（注解）：多组件实例中的辅助组件，其 Pod
  故障不应为整个实例触发角色重启策略。

## 示例

- [重启策略示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/restart-policy/restart-policy.yaml)
- [带 restart-trigger-policy 注解的 CustomComponentsPattern](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/custom-components-pattern.yaml)
