---
id: gang-scheduling
title: Gang 调度
---

Gang 调度（成组调度）是深度学习工作负载的关键能力，提供“全有或全无”的调度语义。它保证一组 Pod 原子调度，避免资源浪费和调度死锁。

RoleBasedGroup 支持两种 gang 调度实现：**Scheduler Plugins** 与 **Volcano**，适配不同集群环境。

## 概述

Gang 调度确保工作负载中的所有 Pod 一起调度：
- 如果某个 Pod 无法调度，所有 Pod 一起等待
- 消除导致资源浪费的部分调度
- 是分布式训练与多角色推理的基础能力

## Scheduler Plugins Gang 调度

Scheduler Plugins 是 Kubernetes 原生的 gang 调度方案。v1alpha2 中通过注解启用：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: scheduler-plugins-gang
  annotations:
    rbg.workloads.x-k8s.io/group-gang-scheduling: "true"
    # 可选：超时时间（秒），默认 60
    rbg.workloads.x-k8s.io/group-gang-scheduling-timeout: "120"
spec:
  roles:
    - name: prefill
      replicas: 2
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: inference:latest

    - name: decode
      replicas: 4
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: inference:latest
```

### 工作原理

1. RBG 控制器创建 `PodGroup.scheduling.x-k8s.io` CR
2. PodGroup 的 `minMember` = 所有角色全部 Pod 数量之和
3. 调度器等到所有 Pod 可同时放置
4. 超时后调度失败

Pod 必须由运行 coscheduling 插件的调度器调度。其 profile 名称在部署 scheduler-plugins 时确定（上游 chart 为 `scheduler-plugins-scheduler`），需通过 `--scheduler-profile-name`（Helm：`controller.features.gangScheduling.schedulerProfileName`）传给控制器，并注入为 `pod.spec.schedulerName`。只有当 scheduler-plugins 替代集群默认调度器、或角色模板自行设置 `schedulerName` 时才可留空。

### Scheduler Plugins PodGroup

```yaml
apiVersion: scheduling.x-k8s.io/v1alpha1
kind: PodGroup
metadata:
  name: scheduler-plugins-gang
  namespace: default
  ownerReferences:
    - apiVersion: workloads.x-k8s.io/v1alpha2
      controller: true
      kind: RoleBasedGroup
      name: scheduler-plugins-gang
spec:
  minMember: 6  # 2 prefill + 4 decode
  scheduleTimeoutSeconds: 120
```

## Volcano Gang 调度

Volcano 是具备高级 gang 调度能力的批调度系统。使用 Volcano 时，为控制器配置 `--scheduler-name=volcano`，或在 Helm values 中设置 `controller.features.gangScheduling.schedulerName: volcano`。

### 通过注解启用

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: volcano-gang
  annotations:
    rbg.workloads.x-k8s.io/group-gang-scheduling: "true"
    # 可选：指定队列
    rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-queue: "default"
    # 可选：指定优先级类
    rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-priority: "high-priority"
spec:
  roles:
    - name: prefill
      replicas: 2
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: inference:latest

    - name: decode
      replicas: 4
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: inference:latest
```

### 重要配置

1. **控制器设置**：RBG 控制器必须配置 `--scheduler-name=volcano`
2. **Pod schedulerName**：为启用 gang 的 RoleBasedGroup 的每个角色自动注入 `volcano`，包括被排除在 gang 约束外的角色，保证整组由同一调度器放置
3. **启用方式**：通过 `group-gang-scheduling` 注解或 CoordinatedPolicy

### Volcano PodGroup

```yaml
apiVersion: scheduling.volcano.sh/v1beta1
kind: PodGroup
metadata:
  name: volcano-gang
  namespace: default
spec:
  minMember: 6  # 2 prefill + 4 decode
  queue: default
  priorityClassName: high-priority
```

### Volcano 特性

- **队列管理**：将工作负载组织到队列
- **优先级类**：为关键工作负载设置优先级
- **资源预留**：为等待中的组预留资源

## CoordinatedPolicy Gang 调度

注解为整组启用“全有或全无”调度。要表达*部分* gang —— “该角色只要能放置 N 个副本就开始启动” —— 使用与 RoleBasedGroup 同名同命名空间的 `CoordinatedPolicy`：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: volcano-gang   # 必须与 RoleBasedGroup 名称一致
  namespace: default
spec:
  policies:
    - name: gang-scheduling
      roles: [prefill, decode]
      strategy:
        scheduling:
          gang:
            minReplicas:
              prefill: 1
              decode: 2
```

- 规则的 `roles` 字段限定 gang 范围：只有列出的角色加入。RoleBasedGroup 的其他角色仍会获得 gang 调度器的 `schedulerName`，整组仍由一个调度器放置，但它们没有 PodGroup 成员关系，也不计入 `minMember`，其 Pod 独立调度。
- 省略 `minReplicas` 表示对规则列出的角色启用全有或全无 gang，`minMember` 为这些角色的 Pod 总数。`group-gang-scheduling` 注解是覆盖所有角色时的特例。
- 每个 `minReplicas` 键必须出现在该规则的 `roles` 中且至少为 1。校验 webhook 会拒绝违反这两条规则的配置。
- 每个 `minReplicas` 还必须对应已存在的角色，且不超过该角色的 `replicas`。这两点依赖 RoleBasedGroup，因此在构建 PodGroup 时而非准入时校验（见[与扩缩容的交互](#interaction-with-scaling)）。
- 多条规则声明 gang 策略时，全有或全无规则覆盖其列出的角色；按角色规则覆盖 `minReplicas` 中列出的角色。覆盖角色为所有规则的并集；同一角色出现在多条规则时取最大最小值。`minReplicas` 为空的规则使其自身角色变为全有或全无。
- CoordinatedPolicy 优先于 `group-gang-scheduling` 注解。

**`minReplicas` 需要 `--scheduler-name=volcano` 且 Volcano >= 1.14。** 它映射到 PodGroup 的 `spec.subGroupPolicy` 字段，一个 subGroup 对应一个 RoleInstance。准入时只校验调度器选择：其他 `--scheduler-name` 下 webhook 会直接拒绝 `minReplicas`。其余要求在构建 PodGroup 时校验，并通过 RoleBasedGroup 上的 `GangConfigured=False` condition 和一条 `IncompatibleGangConfig` 警告事件体现：

- 安装的 Volcano PodGroup CRD 必须实际包含 `subGroupPolicy`（Volcano >= 1.14）。
- `spec.roles[].annotations` 选择了 `RoleInstanceSet` 以外工作负载类型的角色不能与 `minReplicas` 一起使用，因为这些角色不会为 Pod 打上 RoleInstance 名称标签，而 subGroup 成员关系正是从该标签推导的。

### 与扩缩容的交互 {#interaction-with-scaling}

通过准入的 `minReplicas` 是角色 `replicas` 的硬下限，但低于它的缩容请求不会在准入时被拦截：策略表达的是意图，期望工作负载遵守它，因此暂时无法满足的下限是一种需要等待的状态，而不是应拒绝的写请求。此时 PodGroup 保持不变，角色创建与更新被暂停，RoleBasedGroup 会报告：

```console
kubectl get rbg <name> -o jsonpath='{.status.conditions}'
```

即 `GangConfigured=False`、`reason=IncompatibleGangConfig` 的 condition，以及同原因的一条警告事件。事件只在状态切换时触发，无关的工作负载变化不会重复它。该 condition 为 false 期间，RoleBasedGroup 每 5 分钟重新检查一次；编辑 CoordinatedPolicy 或 RoleBasedGroup 均可在数秒内解决，因为两者都被 watch。

暂停角色调和是有意为之。没有 PodGroup 时，期间创建的任何 Pod 都会带 gang 调度器的 `schedulerName` 但没有 gang 成员关系，从而被单独放置并占用加速器，而组的其余部分仍在等待——这正是 gang 调度要防止的结果。已运行的 Pod 继续运行，从 spec 中移除的角色仍会被清理，因此损坏的策略不会钉住用户已释放的资源。

这同样适用于来自 `RoleBasedGroupScalingAdapter`/HPA 的写请求，因此请保持下限不高于自动伸缩器的 `minReplicas`。如需进一步缩容，先在 CoordinatedPolicy 中调低或移除下限。

协同扩缩容（`strategy.scaling.maxSkew`）会分批推进角色，并在当前副本达到 Scheduled 或 Ready 前暂停下一批。这会让被 gang 覆盖且被压制到 gang 下限以下的角色陷入死锁：PodGroup 在整个 gang 能一次性放置前不会放行调度，副本永远无法 Ready，而扩缩容也永远不创建 gang 等待的副本。因此控制器会把低于 gang 下限的协同扩缩容目标抬高到该下限，允许该角色在单步内超出 `maxSkew`。gang 下限优先，因为它是更硬的约束：更大的 skew 只是放宽角色爬坡的平缓程度，而让 gang 挨饿会阻塞整组。

通过注解或 CoordinatedPolicy 启用 gang 调度时，还会为每个被覆盖角色开启 RoleInstance 级 gang 调度，除非角色自行设置 `rbg.workloads.x-k8s.io/role-instance-gang-scheduling`。一个 RoleInstance 是一个调度单元，其 Pod 会被原子地放置和重建，而不是逐个进行。

## 注解配置

| 注解 | 说明 | 是否必需 |
|------------|-------------|----------|
| `rbg.workloads.x-k8s.io/group-gang-scheduling` | 启用 gang 调度 | 否（除非改用 CoordinatedPolicy 启用） |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-timeout` | 超时时间（秒，scheduler-plugins） | 否（默认 60） |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-queue` | Volcano 队列名 | 否 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-priority` | Volcano 优先级类 | 否 |

## 对比

| 特性 | Scheduler Plugins | Volcano |
|---------|-------------------|---------|
| 部署 | 默认 Kubernetes scheduler-plugins | 需要安装 Volcano |
| 队列支持 | 无 | 有 |
| 优先级支持 | 通过 PodPriority | 通过 Volcano 优先级类 |
| 资源预留 | 无 | 有 |
| 按角色 `minReplicas` | 无 | 有（Volcano >= 1.14） |
| 控制器配置 | `--scheduler-profile-name`（除非为默认调度器） | `--scheduler-name=volcano` |

将 scheduler-plugins 作为第二调度器与默认调度器并行运行便于试用 gang 调度，但两个调度器基于对集群的独立视图做放置决策，资源紧张时可能冲突。上游不建议在生产环境这样做；应将 scheduler-plugins 部署为集群默认调度器，并将 `--scheduler-profile-name` 留空。

## 使用场景

- **分布式训练**：所有 worker 必须一起调度
- **多角色推理**：prefill 与 decode Pod 需要协同调度
- **GPU 工作负载**：避免 GPU 被部分分配
- **批处理作业**：作业执行全有或全无

## 示例

- [Scheduler Plugins Gang 调度](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scheduling/scheduler-plugins-gang.yaml)
- [Volcano Gang 调度](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scheduling/volcano-gang.yaml)
- [独占拓扑调度](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scheduling/exclusive-topology.yaml)
