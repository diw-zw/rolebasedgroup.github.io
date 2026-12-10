---
id: introduction
title: 项目简介
slug: /
---

# RoleBasedGroup (RBG)

**RoleBasedGroup (RBG)** 是一个 Kubernetes API，用于编排分布式、有状态的 AI 推理工作负载，具备**多角色协作**、**原生工作负载形态**和**内置服务发现**能力。

它为生产级 LLM 推理提供了统一的部署模型，尤其适合多角色以及 Prefill/Decode 分离（PD 分离）架构。

## 为什么需要 RBG？

原生 Kubernetes 工作负载原语非常适合无状态应用，但 LLM 推理服务有明显差异：

- 它们以**多角色拓扑**运行——网关、路由、Tokenizer、Prefill、Decode、KV Cache 以及传输组件。
- 它们对 **GPU、NVLink、PCIe、RDMA 和网络拓扑高度敏感**。
- 它们在部署、升级、扩缩容和故障恢复时需要**跨角色的原子操作**。
- 它们需要为张量并行和分离式服务提供**稳定的身份与发现机制**。
- 它们往往需要**协同发布**，避免 Prefill 和 Decode 漂移到不兼容的版本。

RBG 将推理服务建模为一个基于角色的组，并作为一个整体进行管理，同时保留 Kubernetes 原生的状态与控制接口。

## 核心概念

| 概念 | 说明 |
|---|---|
| **Role（角色）** | 基本的调度、发布和伸缩单元。每个角色拥有独立的副本数、Pod 形态、依赖关系和策略。 |
| **RoleBasedGroup** | 由多个角色组成的组，共同构成一个逻辑推理服务。 |
| **RoleBasedGroupSet** | 基于同一拓扑模板管理多个 RoleBasedGroup。 |
| **RoleInstance** | 某个角色的一个推理实例：可以是单个 Pod、Leader/Worker Pod 组，或自定义多组件 Pod 组。 |
| **RoleInstanceSet** | 拥有并调和某个角色全部 RoleInstance 的原生工作负载。 |
| **RoleBasedGroupScalingAdapter** | 缩放目标适配器，让 HPA/KEDA/KPA 可以对单个角色进行伸缩。 |
| **CoordinatedPolicy** | 跨角色的更新与伸缩策略，提供最大偏差（max-skew）和推进控制。 |
| **ClusterEngineRuntimeProfile** | 集群级可复用运行时配置，可注入到角色 Pod 中。 |

## 原生工作负载形态

RBG v1alpha2 引入角色形态（Pattern），不再要求用户在通用 Kubernetes 工作负载类型中做选择：

- **StandalonePattern** — 每个实例一个 Pod。
- **LeaderWorkerPattern** — 每个实例包含一个 Leader 和一个或多个 Worker。
- **CustomComponentsPattern** — 多个命名组件，具备显式的生命周期顺序和发现关系。

这些形态直接对应常见推理拓扑，让 RBG 能够在正确的粒度上推理就绪、重启和发布语义。

## 功能概览

RBG 提供 SCOPE 能力：

- **Stable（稳定）** — 拓扑感知的确定性操作和唯一角色身份。
- **Coordination（协同）** — 跨角色策略、协同更新、联动恢复和协同伸缩。
- **Orchestration（编排）** — 角色依赖、启动顺序和拓扑感知的服务发现。
- **Performance（性能）** — Gang 调度、独占拓扑、硬件亲和性和端口分配。
- **Extensible（可扩展）** — 声明式 API、可复用角色模板和引擎运行时配置。

## API 与兼容性

当前 API 版本为 **`workloads.x-k8s.io/v1alpha2`**。

旧版 `v1alpha1` API 以及 `Deployment`、`StatefulSet`、`LeaderWorkerSet` 角色工作负载类型已废弃，仅为迁移兼容保留。新安装应直接使用 v1alpha2 形态；存量用户请参考[迁移指南](/docs/migration-v1alpha1-to-v1alpha2)。

## 项目状态

| 版本 | API | Kubernetes | 说明 |
|---|---|---|---|
| main / 0.9.x 开发中 | `v1alpha2` | Kubernetes 1.28+ | RoleInstanceSet、形态、协同策略、运行时配置、预热 |
| 0.8.x | `v1alpha2` | Kubernetes 1.28+ | v1alpha2 转换、缩放适配器、Gang 调度、端口分配器 |
| 0.7.x | `v1alpha2` | Kubernetes 1.28+ | 稳定的 v1alpha2 发布 |
| 0.6.x | `v1alpha1` 与早期 `v1alpha2` | Kubernetes 1.28+ | 协同伸缩、InstanceSet |

## 社区

- [Slack](https://sgl-fru7574.slack.com/archives/C098X0LQZV5)
- [GitHub Issues](https://github.com/sgl-project/rbg/issues)
- [SGLang 项目](https://github.com/sgl-project/sglang)
