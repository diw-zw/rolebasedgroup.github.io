---
title: RoleBasedGroup 正式发布
authors: [sglang]
tags: [announcement]
---

# RoleBasedGroup 正式发布

RoleBasedGroup (RBG) 是一个用于编排分布式、有状态 AI 推理工作负载的 Kubernetes API。

## 为什么需要 RBG？

传统 Kubernetes 原语并不适合具有以下特点的 LLM 推理服务：
- 以多角色拓扑运行（网关/路由/Prefill/Decode）
- 对 GPU 与网络拓扑高度敏感
- 需要跨角色的原子操作

RBG 将推理服务视为一个**基于角色的组**，作为一个协同整体进行管理。

## SCOPE 能力框架

RBG 提供五项核心能力：

- **Stable（稳定）** - 拓扑感知的确定性操作
- **Coordination（协同）** - 跨角色策略引擎
- **Orchestration（编排）** - 角色依赖与启动顺序
- **Performance（性能）** - 拓扑感知放置
- **Extensible（可扩展）** - 面向未来的部署抽象

## 快速上手

请查看[快速开始指南](/docs/quick_start)，开始使用 RBG 部署 LLM 推理服务。
