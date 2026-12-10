---
id: instance
title: RoleInstance 与 RoleInstanceSet
---

# RoleInstance 与 RoleInstanceSet

RBG v1alpha2 使用两个原生工作负载对象：

- **RoleInstanceSet** — 为每个角色创建的工作负载控制器对象。
- **RoleInstance** — 由该 Set 拥有的一个推理实例。

一个 `RoleInstance` 拥有一个或多个 Pod。角色或 RoleInstanceSet 还可以创建 headless Service 以获得稳定 DNS 名称。它是 RBG 进行发布、重启、就绪判断和状态聚合的单元。

## RoleInstanceSet

`RoleInstanceSet` 是 RBG 为每个角色创建的工作负载。它不是通用的 Kubernetes StatefulSet 或 Deployment；它理解角色的形态（pattern）以及其拥有的 RoleInstance 的生命周期。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleInstanceSet
metadata:
  name: inference-prefill
spec:
  replicas: 2
  selector:
    matchLabels:
      rbg.workloads.x-k8s.io/role-instance-owner: inference-prefill
  roleInstanceTemplate:
    spec:
      components:
        - name: prefill
          size: 1
          template:
            spec:
              containers:
                - name: prefill
                  image: example/inference:latest
```

通常不需要直接创建该对象。RBG 会根据 RoleBasedGroup 中的角色定义自动创建并管理它。

## RoleInstance

`RoleInstance` 表示某个角色的一个推理实例。

根据角色形态不同，RoleInstance 可以拥有：

- 一个 Pod（`standalonePattern`）；
- 一个 leader Pod 和一个或多个 worker Pod（`leaderWorkerPattern`）；
- 一组命名组件 Pod（`customComponentsPattern`）。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleInstance
metadata:
  name: inference-prefill-0
spec:
  restartPolicyConfig:
    type: RecreateRoleInstanceOnPodRestart
    activateAfter: Ready
  components:
    - name: prefill
      size: 1
      template:
        spec:
          containers:
            - name: prefill
              image: example/inference:latest
```

## 就绪状态

RBG 将就绪状态从 RoleInstance 聚合到 RoleInstanceSet，再聚合到父 RoleBasedGroup。

| 字段 | 含义 |
|---|---|
| `spec.readyPolicy` | 组件就绪状态的聚合方式。 |
| `spec.readinessGates` | 实例变为 Ready 前额外评估的门条件。 |
| `status.phase` | 当前生命周期阶段。 |
| `status.conditions` | 标准 conditions，包括 `RoleInstanceReady`。 |

## 重启与恢复

对于多 Pod 的 RoleInstance，使用 `restartPolicyConfig` 控制重启与恢复行为：

```yaml
restartPolicyConfig:
  type: RecreateRoleInstanceOnPodRestart
  activateAfter: Ready
  baseDelaySeconds: 30
  maxDelaySeconds: 600
  maxGroupRestarts: 3
```

完整的重启与有限次组恢复语义请见[故障处理](/docs/features/failure-handling)。

## 原地更新

当仅可变 Pod 字段（例如容器镜像）发生变化时，RoleInstance 支持原地更新。当更新不满足原地更新条件时，RBG 会按照角色的发布策略回退为重建 Pod。

发布策略请见[更新策略](/docs/features/update-strategy)。

## Headless Service

RoleInstance 内的组件可以引用 headless Service 以获得稳定 DNS 名称。这对 leader/worker 和自定义组件形态很有用——这些组件之间需要相互发现。

## 与 RoleBasedGroup 的关系

通常在 RoleBasedGroup 中定义期望拓扑，控制器随后为每个角色创建一个 RoleInstanceSet，并为每个副本创建一个 RoleInstance：

```mermaid
flowchart LR
    RBG[RoleBasedGroup] --> RIS[RoleInstanceSet]
    RIS --> RI0[RoleInstance 0]
    RIS --> RI1[RoleInstance 1]
    RI0 --> Pod0[Pods]
    RI1 --> Pod1[Pods]
```

使用[工作负载形态](/docs/features/patterns)来选择每个 RoleInstance 内部 Pod 的组织方式。
