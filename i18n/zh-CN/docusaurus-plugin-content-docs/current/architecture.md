---
id: architecture
title: 架构
---

# 架构

RBG 是一个面向基于角色的分布式、有状态推理工作负载的 Kubernetes 原生控制面。它将推理服务视为一组协同的角色，而不是一组彼此独立的工作负载。

## 核心对象

RBG 使用分层对象模型：

1. **RoleBasedGroup / RoleBasedGroupSet** — 面向用户的 API。RoleBasedGroup 定义完整推理拓扑；RoleBasedGroupSet 管理同一拓扑的多份副本。
2. **RoleInstanceSet** — RBG 为每个角色创建的原生工作负载，负责一组 RoleInstance 及其发布、伸缩和恢复策略。
3. **RoleInstance** — 某个角色的一个推理实例。一个 RoleInstance 可以拥有一个 Pod、一组 Leader/Worker Pod，或一个自定义多组件 Pod 组。
4. **Pod** — 实际运行的推理引擎及其 sidecar。

RBG 还会与以下对象集成：

- **RoleBasedGroupScalingAdapter** — HPA/KEDA/KPA 的伸缩目标，将弹性伸缩决策映射回某个具体角色。
- **CoordinatedPolicy** — 独立策略对象，保证多角色滚动更新和伸缩保持在配置的偏差范围内。
- **ClusterEngineRuntimeProfile** — 集群级配置，将共享运行时设置、sidecar、卷和补丁注入角色 Pod。
- **RoleBasedGroupWarmup** — 部分推理引擎在流量接入前使用的预热辅助对象。

## 控制器流程

RBG 控制器持续调和期望的角色拓扑：

1. 校验角色定义，包括形态选择、重启策略、发布策略和运行时配置引用。
2. 为每个角色创建或更新对应的 RoleInstanceSet。
3. RoleInstanceSet 控制器根据所选形态创建 RoleInstance：
   - **StandalonePattern** — 每个实例一个 Pod。
   - **LeaderWorkerPattern** — 每个实例一个 Leader 和一个或多个 Worker，常用于张量并行推理。
   - **CustomComponentsPattern** — 多个命名组件，具备显式顺序和发现关系。
4. RoleInstance 控制器创建并更新其拥有的 Pod 与实例级状态；RoleInstanceSet 调和器为角色创建 headless Service。
5. RBG 控制器将角色与实例状态聚合到父 RoleBasedGroup，包括就绪、发布进度、重启预算和阻塞条件。
6. 可选控制器会应用跨角色 CoordinatedPolicy 规则、Gang 调度注解、独占拓扑约束、端口分配和引擎运行时配置注入。

```mermaid
flowchart LR
    User[User / GitOps] --> RBG[RoleBasedGroup]
    RBG --> RIS[RoleInstanceSet]
    RIS --> RI[RoleInstance]
    RI --> Pod[Pod]
    RI --> SVC[Headless Service]
    RBG --> RBGSA[Scaling Adapter]
    RBG --> CERP[Engine Runtime Profile]
    RBG --> CP[CoordinatedPolicy]
    RBG --> Status[Aggregated status]
```

## 调和与状态

RBG 不会把工作负载状态压缩成一个单一的 ready/not-ready 位。状态模型从底层 RoleInstanceSet 和 RoleInstance 聚合而来：

- 每个角色上报期望、当前、就绪、已更新和可用副本数。
- 每个 RoleInstance 上报就绪状态、重启预算、发布状态和组件级健康。
- 父组暴露 `Ready`、`Progressing`、`Degraded` 等 Kubernetes conditions 以及角色级阻塞信息。

这让 CLI 和自动化行为可预测：`kubectl get rbg` 展示简洁视图，`kubectl describe rbg` 和 API 则暴露完整细节。

## 部署形态

RBG 支持常见 LLM 服务拓扑，用户无需手工编排 Deployment 和 StatefulSet 图。

### 聚合单节点

单个引擎在同一个节点上同时处理 Prefill 和 Decode。适合小模型以及低延迟、低吞吐部署。

![single-node](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/single-node.jpg)

### 聚合多节点

一个逻辑推理实例跨多个节点，通常用于张量并行。RBG 使用 LeaderWorkerPattern 或 CustomComponentsPattern 将同一实例的 Pod 组织在一起，并注入所需的发现信息。

![multi-nodes](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/multi-nodes.jpg)

### Prefill/Decode 分离

Prefill 和 Decode 作为独立角色运行，各自拥有伸缩与发布策略。CoordinatedPolicy 可以在更新或伸缩时避免两个角色漂移过大。

![pd-disagg](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/pd-disagg.jpg)

## 服务发现与调度

RBG 将完整角色拓扑以环境变量和 Kubernetes 标签的形式注入 Pod。这消除了独立服务注册表的需要，并让组件启动顺序显式化。

对于性能敏感的推理，RBG 集成了：

- scheduler-plugins Gang 调度，
- Volcano Gang 调度，
- 独占拓扑放置，
- 拓扑感知节点选择，
- 多进程引擎的端口分配。

## 兼容模式

RBG 为存量 v1alpha1 用户保留了兼容路径，但推荐 API 是 `workloads.x-k8s.io/v1alpha2`。已废弃的 `Deployment`、`StatefulSet` 和 `LeaderWorkerSet` 角色工作负载类型已被 `RoleInstanceSet` 取代。新安装应直接使用 v1alpha2 形态；存量用户请参考迁移指南。

详细迁移路径见 [v1alpha1 迁移到 v1alpha2](/docs/migration-v1alpha1-to-v1alpha2)。
