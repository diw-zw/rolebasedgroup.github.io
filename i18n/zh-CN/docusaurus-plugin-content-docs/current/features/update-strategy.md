---
id: update-strategy
title: 更新策略
---

滚动更新对在线服务的零停机至关重要，对 LLM 推理服务尤其关键。RoleBasedGroup 支持多种更新策略，并提供细粒度控制。

## 概述

v1alpha2 中，每个角色都可以配置自己的 `rolloutStrategy`：

```yaml
roles:
  - name: inference
    replicas: 4
    rolloutStrategy:
      type: RollingUpdate
      rollingUpdate:
        type: RecreatePod  # 或 InPlaceIfPossible
        maxUnavailable: 1
        maxSurge: 1
```

## 更新类型

| 类型 | 说明 | 适用场景 |
|------|-------------|----------|
| `RecreatePod` | 先删除旧 Pod 再创建新 Pod | 有状态工作负载、GPU Pod |
| `InPlaceIfPossible` | 尽量原地更新 Pod spec，避免重建 | 镜像更新、资源变更 |
| `InPlaceOnly` | **已废弃。** 未单独实现，行为与 `InPlaceIfPossible` 完全相同 | 改用 `InPlaceIfPossible` |

### RecreatePod 策略

删除旧 Pod 并创建新 Pod。对 GPU 工作负载更安全：

```yaml
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: RecreatePod
    maxUnavailable: 1
```

有状态 RoleInstanceSet 的重建式发布和缩容会遵循 `spec.lifecycle.preDelete`。要阻塞删除，消费者必须在 RoleInstance 进入 `PreparingDelete` 前，为其添加与 `labelsHandler` 匹配的标签，或 `finalizersHandler` 中列出的 finalizer。控制器会等到匹配标记被移除后才请求删除。

### InPlaceIfPossible 策略

当仅特定字段（镜像、资源）变化时原地更新 Pod。更新更快、干扰更小：

```yaml
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    maxUnavailable: 1
    inPlaceUpdateStrategy:
      gracePeriodSeconds: 30  # 强制更新前的等待时间
```

**支持原地更新**：
- 容器镜像变更
- 资源 requests/limits 变更
- 部分环境变量变更

**不支持原地更新**：
- Pod spec 变更（卷、端口等）
- 新增容器
- 需要 Pod 重建

## 配置参数

| 参数 | 说明 | 默认值 |
|-----------|-------------|---------|
| `maxUnavailable` | 更新期间最多不可用 Pod 数 | 1 |
| `maxSurge` | 更新期间最多额外 Pod 数 | 0 |
| `partition` | 仅更新序号 >= partition 的 Pod | 0 |

### maxUnavailable

可以是绝对数量或百分比：

```yaml
rollingUpdate:
  maxUnavailable: 2        # 绝对数量
  # 或
  maxUnavailable: "10%"    # 副本数百分比
```

### maxSurge

更新期间创建的额外 Pod，用于加快发布：

```yaml
rollingUpdate:
  maxSurge: 2              # 绝对数量
  # 或
  maxSurge: "20%"          # 副本数百分比
```

对于有状态 RoleInstanceSet，早期回滚（B 尚未发布完成时 A → B → A）会在基础实例被替换期间保留已有 surge。当 `maxSurge` 大于零时，控制器会在替换实例前把替换范围记录到 `status.rolloutReplacementState`。这在控制器重启后仍能保护 surge。

当当前更新范围内每个基础实例在回滚 revision 上 Ready、不在终止中、且已观测到当前 generation 时，surge 被释放。缺失的成员也会保持保护状态。

保存的位置边界无法在稀疏成员关系变化后识别原成员。例如填补间隔会让位置 2 从 `[0,2,4]` 中的成员 4 变成 `[0,1,2,4]` 中的成员 2。因此控制器检查整个当前更新范围，而不是按新布局重新解释保存的边界。这使用现有状态字段，在所有间隔被填补后同样适用。

因此修改 `partition` 或 `replicas` 可能在新符合条件的成员缺失或不健康时保留 surge，即使原替换已恢复。当前更新范围之外的成员不会推迟完成。缩容期间，健康的前基础实例可以作为剩余 surge。暂停会保留未完成的保护；当前更新范围为空或目标 revision 变化则结束保护。

### partition

控制哪些 Pod 被更新（StatefulSet 风格）：

```yaml
rollingUpdate:
  partition: 2  # 序号 >= 2 的 Pod 被更新
```

适用于：
- 金丝雀更新
- 渐进式发布
- 在特定实例上测试

## 示例：InPlaceIfPossible 滚动更新

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-cluster
spec:
  roles:
    - name: prefill
      replicas: 4
      minReadySeconds: 10
      rolloutStrategy:
        type: RollingUpdate
        rollingUpdate:
          type: InPlaceIfPossible
          maxUnavailable: 1
          inPlaceUpdateStrategy:
            gracePeriodSeconds: 30
      standalonePattern:
        template:
          spec:
            containers:
              - name: inference
                image: inference:v1
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

### 更新镜像

```bash
kubectl patch rolebasedgroup inference-cluster --type='json' -p='[
  {
    "op": "replace",
    "path": "/spec/roles/0/standalonePattern/template/spec/containers/0/image",
    "value": "inference:v2"
  }
]'
```

使用 `InPlaceIfPossible` 时，Pod 会被原地更新（容器重启），而不是整 Pod 重建。

## 示例：partition 配置

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-cluster
spec:
  roles:
    - name: inference
      replicas: 4
      rolloutStrategy:
        type: RollingUpdate
        rollingUpdate:
          type: RecreatePod
          maxUnavailable: 1
          partition: 2  # 仅更新 Pod 2、3
      standalonePattern:
        template:
          spec:
            containers:
              - name: inference
                image: inference:v1
```

partition=2 时：
- 序号 < 2 的 Pod（0、1）保持旧版本
- 序号 >= 2 的 Pod（2、3）更新到新版本

适用于在全量发布前先在一部分 Pod 上验证新版本。

## 协同滚动更新

多角色更新时，使用 CoordinatedPolicy 保持角色同步：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: coordinated-rollout
spec:
  policies:
    - name: prefill-decode-sync
      roles:
        - prefill
        - decode
      strategy:
        rollingUpdate:
          maxSkew: "1%"
          maxUnavailable: "10%"
```

详见[协同策略](/docs/features/coordinated-policy)。

## 示例：滚动更新操作

### 滚动更新示例

1. 创建一个多角色 RoleBasedGroup：

   ```bash
   kubectl apply -f examples/basic/rbg/update-strategy/rolling-update.yaml
   ```

1. 更新角色并观察发布：

   ```bash
   kubectl patch rolebasedgroup rolling-update-demo --type='json' -p='[
     {
       "op": "replace",
       "path": "/spec/roles/0/standalonePattern/template/metadata/labels/appVersion",
       "value": "v2"
     }
   ]'
   ```

1. 查看发布状态：

   ```bash
   kubectl get rolebasedgroup rolling-update-demo -ojsonpath='{.status}'
   ```

### partition 更新示例

1. 创建带 partition 的 RoleBasedGroup：

   ```bash
   kubectl apply -f examples/basic/rbg/update-strategy/rolling-update-with-partition.yaml
   ```

1. 更新并验证 partition 行为：

   ```bash
   kubectl patch rolebasedgroup rolling-update-with-partition --type='json' -p='[
     {
       "op": "replace",
       "path": "/spec/roles/0/standalonePattern/template/metadata/labels/appVersion",
       "value": "v2"
     }
   ]'
   ```

1. 确认只有序号 >= partition 的 Pod 被更新：

   ```bash
   kubectl get pods -l rbg.workloads.x-k8s.io/group-name=rolling-update-with-partition
   ```

## 支持的形态

| 形态 | maxUnavailable | maxSurge | partition | InPlaceIfPossible |
|---|---|---|---|---|
| `standalonePattern` | ✓ | ✓ | ✓ | ✓ |
| `leaderWorkerPattern` | ✓ | ✓ | ✓ | ✓ |
| `customComponentsPattern` | ✓ | ✓ | ✓ | ✓ |

`partition` 作用于形态拥有的 RoleInstance 序号，不要求 LeaderWorkerSet。

## 示例

- [滚动更新](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/update-strategy/rolling-update.yaml)
- [带 partition 的滚动更新](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/update-strategy/rolling-update-with-partition.yaml)
- [协同滚动更新](https://github.com/sgl-project/rbg/tree/main/examples/basic/coordinated-policy/coordinated-rolling-update.yaml)
