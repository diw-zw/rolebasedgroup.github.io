---
id: index
title: "最佳实践导读"
sidebar_label: "导读"
slug: /
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

这组最佳实践面向了解 Kubernetes Pod、Service 和调度的推理服务开发者、平台工程师。本节不逐个罗列 RBG（RoleBasedGroup）字段，而是跟随一个团队从第一次部署走到日常运维：单实例、多机实例、多角色、协同、恢复、更新、维护、预热、动态端口、扩缩容和共享缓存。

下面用一个团队的部署和运维过程串联场景；它是示例叙述，不代表某个用户的实测结果。团队已经拿到推理引擎的镜像、模型权重和启动参数，希望把服务部署到 Kubernetes，并持续维护它。

## 不同部署场景，使用同一套角色模型

<BestPracticeDiagram kind="overview" />

图：请求 Service 选择 Router 实例。实线表示请求路径，虚线表示引擎实现的 KV Cache 传输。每个引擎实例可按模型要求选择单 Pod 或 Leader/Worker 形态。

### 先把一个模型跑起来

最初，模型能在一台机器上运行。团队把引擎放入 `inference` 角色，使用 `standalonePattern`：一个实例就是一个 Pod，`replicas` 决定实例数。Pod 可以申请一张或多张 GPU，单 Pod 并不意味着单卡。模型启动参数仍由引擎决定，RBG 负责管理实例集合。

团队给引擎配置健康探针，并创建普通 Service 接收请求。默认 Stateful 模式提供稳定序号；实例可互相替代时选择 Stateless 模式。详见 [单实例部署](./standalone.md)。

### 单机装不下，扩展一个实例的规模

模型变大后，单台机器的显存不足。团队把该角色换成 `leaderWorkerPattern`，让 Leader 和 Worker 共同运行一个实例。这里的变化是实例内部从一个 Pod 变成多个 Pod，增加 `replicas` 则仍然是增加完整推理实例。

例如两台机器各提供八张 GPU：`size: 2` 表示两个 Pod，张量并行度可以设为 16，不能直接把 `size` 当成并行度。团队把 RBG 注入的 Leader 地址、成员总数和成员序号传给引擎，并检查跨节点通信。详见[多机实例部署](./multi-node.md)。

### 输入与输出负载不同，拆分服务职责

长输入增多后，团队需要分别规划 Prefill（处理输入、计算初始缓存）和 Decode（逐 token 生成输出）的资源。采用 PD（Prefill-Decode）分离后，一个 RBG 包含 Router、Prefill、Decode 三个角色。角色可以独立设置副本数，内部又可以分别选择单 Pod 或 Leader/Worker 形态。

Router 负责请求路由，RBG 提供角色依赖与地址发现；引擎负责 Prefill 与 Decode 间的 KV Cache（Key/Value 缓存）传输。团队将共享镜像、卷和资源放进 `roleTemplates`，角色只覆盖启动参数等差异。详见[PD 分离部署](./pd-discovery.md)。

## 在已部署的示例上继续运维

恢复与运维章节复用前面的清单。命令使用当前 Kubernetes context 和命名空间，修改前先核对两者；在测试命名空间演练，临时修改期间停止竞争写入的自动扩缩容或 GitOps。

| 起点 | 实际演练 | 演练期间的容量 |
| --- | --- | --- |
| `pd-inference`：Prefill、Decode、Router 各一个 | [两类引擎各扩为两个](./coordination.md)，验证就绪和 Router 后端刷新，再缩回各一个 | 16 张 GPU、四份 RDMA 资源，Router 不变 |
| `multi-engine`：一个 Leader、一个 Worker | [删除 Worker 并恢复实例](./recovery.md)，比较两个 Pod UID，再验证推理 | 16 张 GPU，单实例恢复期间中断服务 |
| `single-engine`：一个四卡 Pod | [镜像更新](./inplace-update.md)，再按需[注入 Patio、演练删除排空](./runtime-hooks.md) | 更新使用 4 张 GPU，双实例排空演练使用 8 张 |
| 同一个健康 `single-engine` | [扩为三个、下线 1、新增 3、灰度 3](./maintenance-canary.md)，验证失败时[暂停并恢复保存的镜像](./rollback.md) | 12 张 GPU，保留灰度前快照 |

保持各部署的模型、端口、存储和 GPU/TP 配置。新增副本需要额外 CPU、节点内存及模型卷并发挂载能力；需要回调、排空处理程序或 Router 刷新的步骤会明确前提。每次演练都包含请求验证与收尾，接受的变化要写回源清单，避免后续 apply 覆盖。

## 运行过程中遇到问题，再选择对应的控制方式

服务能够处理请求以后，团队面对的问题变成：如何安全发布、成员故障怎么办、容量如何跟随流量。不同问题对应不同控制范围：成员故障影响一个完整实例，更新策略作用于角色，协同策略约束多个角色。

| 过程中遇到的问题 | 团队采用的 RBG 方式 | 阅读入口 |
| --- | --- | --- |
| Prefill 扩容很快，Decode 仍在等待资源；两边新增容量不能形成完整请求路径 | 同名 `CoordinatedPolicy` 用 `scaling.maxSkew` 控制创建、扩容进度差；`OrderReady` 等待本批就绪 | [角色协同扩容与更新](./coordination.md) |
| 多机实例中的 Worker 重启，Leader 一直等待旧连接 | 用 `RecreateRoleInstanceOnPodRestart` 重建故障实例的所有成员；配置退避和恢复预算 | [实例故障恢复](./recovery.md) |
| 发布镜像或修改 Pod 配置时，模型重新下载和加载耗时很长 | 支持的镜像变更优先原地更新；必须重建时用 `Preferred` 原地调度复用节点缓存 | [原地更新与调度](./inplace-update.md) |
| 删除实例会中断长请求 | 在 `lifecycle.preDelete` 声明信号标签，由外部程序摘流、排空后解除等待 | [运行时与生命周期](./runtime-hooks.md) |
| 想下线某个有问题的实例，而不是默认的最后一个 | Stateful 模式同时设置 `excluded-ordinals` 和目标副本数；配合删除钩子 | [实例下线与灰度发布](./maintenance-canary.md) |
| 新版本出现错误，希望停止扩大影响并回退 | 用 `paused`、`partition` 限制后续更新，核对历史配置再回滚 | [发布暂停与回滚](./rollback.md) |
| 新实例从远端存储读取权重，启动时间不可控 | 部署前用 `RoleBasedGroupWarmup` 在目标节点预热镜像或权重，业务 Pod 使用同一路径 | [部署前预热](./warmup.md) |
| 多个 hostNetwork Pod 共用节点，固定端口冲突 | 启用端口分配器，Leader 申请端口、Worker 引用同一结果 | [动态端口](./dynamic-port.md) |
| 流量变化快，人工调整副本不及时 | 为角色启用 ScalingAdapter，接入 HPA/KEDA；有延迟目标时评估 rbg-planner | [容量与自动扩缩容](./scaling.md) |
| 多个实例反复计算相同前缀 | 用 RBG 部署 Mooncake Master/Store，由 SGLang HiCache 读写共享缓存 | [共享 KV Cache](./mooncake.md) |

协同更新限制的是更新进度差，不保证跨版本协议兼容。原地更新会重启容器，也不保证保留进程内或 GPU 显存中的 KV Cache。团队需要同时验证引擎协议、请求错误率和延迟，不能只根据 Pod Ready 判断业务是否健康。

## 辅助能力与特定场景支持

### 把重复的运维配置交给平台管理

团队维护多个模型后，不再反复复制相同的 Pod 配置。`roleTemplates` 复用一个 RBG 内的 Pod 配置；`ClusterEngineRuntimeProfile` 在集群范围提供公共 sidecar、初始化容器、卷和容器补丁。前者减少模型角色之间的重复，后者供多个服务引用公共运行时配置。

例如 Patio 作为辅助容器协调引擎生命周期、提供指标；可选 Wrapper 适配引擎启动命令。推理流量仍从 Router 到 Engine，摘流与缓存保存动作由相应外部程序执行。详见[运行时集成](./runtime-hooks.md)。

### 给复杂拓扑和硬件限制选择明确的表达方式

如果一个实例内有多个不同职责的组件，团队可以使用 `customComponentsPattern`，配置组件发现和创建、删除顺序。多 Pod 分布式实例需要一起获得资源时，配合 Gang 调度；模型对互联域或节点拓扑敏感时，配置独占拓扑与亲和性。RDMA（Remote Direct Memory Access，远程直接内存访问）设备和 GPU 驱动需要由集群提供，RBG 不代替设备插件或网络配置。

详见[工作负载形态](/zh-CN/docs/features/patterns)、[Gang 调度](/zh-CN/docs/features/gang-scheduling)、[独占拓扑](/zh-CN/docs/features/exclusive-topology)和[动态端口与组件发现](./dynamic-port.md)。

### 上线前验证整个生命周期

团队在测试集群验证创建、扩容、成员故障、灰度、回滚和删除，记录控制器延迟与引擎延迟。大规模编排可用 KWOK 模拟 Pod；真实模型、GPU、网络和缓存性能仍需真实资源压测。详见[规模化验证与检查清单](./validation.md)。

后续实践中的配置均使用 `workloads.x-k8s.io/v1alpha2`。示例镜像和模型沿用上游资料用于说明配置，不表示任意引擎版本都兼容；执行前应核对已安装的 CRD、控制器、引擎版本及设备资源。各章会区分完整清单与配置节选，并给出进一步阅读和验证方式。
