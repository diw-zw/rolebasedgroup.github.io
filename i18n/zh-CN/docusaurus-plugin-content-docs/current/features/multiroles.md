---
id: multiroles
title: 多角色
---

RoleBasedGroup 支持配置任意数量的角色和任意工作负载类型，并通过依赖关系定义角色之间的启动顺序。

![rbg](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/rbg.jpg)

## 概述

在 v1alpha2 中，一个 RoleBasedGroup 可以包含多个角色，每个角色可以拥有：
- 独立的副本数
- 不同的工作负载形态（standalone、leader-worker、custom components）
- 依赖其他角色以控制启动顺序
- 独立的发布策略和重启策略

## 角色依赖

角色可以通过 `dependencies` 控制启动顺序。带依赖的角色只有在全部被依赖角色就绪后才会创建。

```yaml
spec:
  roles:
    - name: frontend
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: frontend
                image: nginx:latest

    - name: backend
      replicas: 3
      dependencies: ["frontend"]  # backend 在 frontend 就绪后启动
      standalonePattern:
        template:
          spec:
            containers:
              - name: backend
                image: nginx:latest
```

详细文档见[角色依赖](/docs/features/role-dependencies)。

## 工作负载形态

每个角色可以使用三种工作负载形态之一：

| 形态 | 说明 |
|---------|-------------|
| `standalonePattern` | 每个实例一个 Pod |
| `leaderWorkerPattern` | 每个实例一个 Leader + 多个 Worker（用于 TP） |
| `customComponentsPattern` | 异构 Pod 组 |

详细文档见[工作负载形态](/docs/features/patterns)。

## 示例：组合不同形态的多角色

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: multi-role-demo
spec:
  roles:
    # 使用 standalone 形态的角色
    - name: gateway
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: gateway
                image: gateway:latest

    # 使用 leader-worker 形态的角色（TP=4）
    - name: inference
      replicas: 2
      dependencies: ["gateway"]
      leaderWorkerPattern:
        size: 4
        template:
          spec:
            containers:
              - name: sglang
                image: sglang:latest
                resources:
                  limits:
                    nvidia.com/gpu: "1"

    # 使用 custom components 形态的角色
    - name: disaggregated
      replicas: 1
      customComponentsPattern:
        components:
          - name: prefill
            size: 1
            template:
              spec:
                containers:
                  - name: prefill
                    image: prefill:latest
          - name: decode
            size: 4
            template:
              spec:
                containers:
                  - name: decode
                    image: decode:latest
```

## 基于角色的伸缩

每个角色都可以独立配置伸缩：

```yaml
roles:
  - name: prefill
    replicas: 2
    scalingAdapter:
      enable: true
    standalonePattern:
      template:
        ...

  - name: decode
    replicas: 4
    scalingAdapter:
      enable: true
    standalonePattern:
      template:
        ...
```

HPA 可以通过 RoleBasedGroupScalingAdapter 面向单个角色。详见[自动伸缩](/docs/features/autoscaler)。

## 示例

- [多角色 + Standalone 形态](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/standalone-pattern.yaml)
- [多角色 + Leader-Worker 形态](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/leader-worker-pattern.yaml)
- [多角色依赖](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/dependency/role-dependencies.yaml)
