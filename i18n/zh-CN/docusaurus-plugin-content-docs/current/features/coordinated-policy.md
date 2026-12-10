---
id: coordinated-policy
title: 协同策略
---

CoordinatedPolicy 是 v1alpha2 引入的独立 CRD，用于在 RoleBasedGroup 的多个角色之间执行协同操作，确保角色在更新或扩缩容期间不会偏离过大。

## 概述

在 PD 分离推理这类复杂多角色部署中，不同角色（prefill、decode）需要在以下过程中保持同步：

- **滚动更新**：避免某个角色更新进度远超其他角色
- **扩缩容**：确保角色一起伸缩，维持容量平衡

CoordinatedPolicy 通过 `maxSkew` 和 `progression` 控制实现协同。

## CoordinatedPolicy CRD

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: pd-rollout-policy
  namespace: default
spec:
  policies:
    - name: prefill-decode-rollout
      roles:
        - prefill
        - decode
      strategy:
        rollingUpdate:
          maxSkew: "1%"
          maxUnavailable: "10%"
```

### 关键字段

| 字段 | 说明 |
|-------|-------------|
| `policies` | 要应用的协同策略列表 |
| `policies[].name` | 策略名称标识 |
| `policies[].roles` | 参与协同的角色名列表 |
| `policies[].strategy` | 协同策略配置 |

## 协同滚动更新

### maxSkew

控制协同角色之间允许的最大更新进度差：

- `"1%"`：进度差最多 1%
- `"10%"`：允许更大偏差，以换取更快更新
- `1`：Pod 数量差的绝对值

### 示例：协同滚动更新

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: pd-inference
spec:
  roles:
    - name: prefill
      replicas: 7
      minReadySeconds: 10
      rolloutStrategy:
        type: RollingUpdate
        rollingUpdate:
          type: InPlaceIfPossible
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: prefill-engine:v1

    - name: decode
      replicas: 3
      minReadySeconds: 10
      rolloutStrategy:
        type: RollingUpdate
        rollingUpdate:
          type: InPlaceIfPossible
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: decode-engine:v1

---
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: pd-rollout-policy
spec:
  policies:
    - name: prefill-decode-rollout
      roles:
        - prefill
        - decode
      strategy:
        rollingUpdate:
          maxSkew: "1%"
          maxUnavailable: "10%"
```

RoleBasedGroup 更新时，CoordinatedPolicy 保证：
- prefill 与 decode 角色同步更新
- 更新进度差保持在 `maxSkew` 范围内
- 更新期间最多 `maxUnavailable` 个 Pod 不可用

## 协同扩缩容

协同扩缩容确保扩容时各角色共同扩容。

### Progression 类型

| 类型 | 说明 |
|------|-------------|
| `OrderScheduled` | Pod 完成调度后即推进（更快，安全性较低） |
| `OrderReady` | Pod 完全就绪后推进（更慢，更安全） |

### 示例：简单协同扩缩容

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: simple-inference
spec:
  roles:
    - name: prefill
      replicas: 10
      scalingAdapter:
        enable: true
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: prefill-engine:latest

    - name: decode
      replicas: 10
      scalingAdapter:
        enable: true
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: decode-engine:latest

---
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: simple-scaling-policy
spec:
  policies:
    - name: prefill-decode-scaling
      roles:
        - prefill
        - decode
      strategy:
        scaling:
          maxSkew: "10%"
          progression: OrderScheduled
```

### 示例：安全协同扩缩容

对于关键部署，希望 Pod 完全就绪后再继续推进：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: safe-progressive-deployment
spec:
  roles:
    - name: prefill
      replicas: 50
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: prefill-engine:latest
            readinessProbe:
              exec:
                command: ["/bin/sh", "-c", "echo 1"]
              successThreshold: 3
              periodSeconds: 3
              initialDelaySeconds: 10

    - name: decode
      replicas: 30
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: decode-engine:latest
            readinessProbe:
              exec:
                command: ["/bin/sh", "-c", "echo 1"]
              successThreshold: 3
              periodSeconds: 3
              initialDelaySeconds: 10

---
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: safe-scaling-policy
spec:
  policies:
    - name: prefill-decode-scaling
      roles:
        - prefill
        - decode
      strategy:
        scaling:
          maxSkew: "5%"
          progression: OrderReady
```

使用 `OrderReady` 时：
- 同一批次内所有 Pod 必须完全就绪，下一批次才开始
- 对关键工作负载更安全，但扩容更慢
- `maxSkew: "5%"` 保证偏差最小

当同一策略还配置了 `scheduling.gang` 时，分批推进的角色不会被压制到低于 gang 最小值：批次会等待被 gang 扣留的就绪状态，而 gang 也在等待批次不会创建的副本，形成互相等待。因此 gang 最小值会在单步内覆盖 `maxSkew`。参见 [Gang 调度](/docs/features/gang-scheduling#interaction-with-scaling)。

## 使用场景

CoordinatedPolicy 适用于：

- **PD 分离推理**：prefill 与 decode 必须保持平衡
- **多角色训练**：协调器与 worker 需要同步更新
- **生产部署**：将更新期间容量失衡的风险降到最低

## 示例

- [协同滚动更新](https://github.com/sgl-project/rbg/tree/main/examples/basic/coordinated-policy/coordinated-rolling-update.yaml)
- [协同扩缩容](https://github.com/sgl-project/rbg/tree/main/examples/basic/coordinated-policy/coordinated-scaling.yaml)
