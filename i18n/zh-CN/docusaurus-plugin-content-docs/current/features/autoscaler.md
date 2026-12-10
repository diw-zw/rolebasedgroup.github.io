---
id: autoscaler
title: 自动伸缩
---

RoleBasedGroup 提供 `scalingAdapter`，可与 HPA、KEDA 或 KPA 集成，动态调整单个角色的副本数量。

RoleBasedGroupScalingAdapter（RBGSA）会镜像父 RoleBasedGroup 的 `status.roleStatuses[].readyReplicas` 并暴露为 `status.readyReplicas`，HPA 无需跨资源查询即可直接读取就绪状态。

![autoscaler](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/autoscaler.jpg)

## 概述

v1alpha2 中，每个角色都可以启用 `scalingAdapter` 以允许外部弹性伸缩：

```yaml
roles:
  - name: prefill
    replicas: 2
    scalingAdapter:
      enable: true
    standalonePattern:
      template:
        spec:
          containers:
            - name: prefill
              image: inference:latest
              resources:
                requests:
                  cpu: "2"
                  memory: "8Gi"
```

当 `scalingAdapter.enable` 为 `true` 时：
- 控制器自动创建 RoleBasedGroupScalingAdapter CR
- 适配器生命周期与 RoleBasedGroup 绑定
- HPA 可以将适配器的 scale 子资源作为目标

## RoleBasedGroupScalingAdapter CRD

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroupScalingAdapter
metadata:
  name: prefill-scaling-adapter
  namespace: default
spec:
  scaleTargetRef:
    name: inference-cluster  # RoleBasedGroup 名称
    role: prefill             # 要伸缩的角色名
status:
  readyReplicas: 2
  replicas: 2
```

### 关键字段

| 字段 | 说明 |
|-------|-------------|
| `scaleTargetRef.name` | RoleBasedGroup 名称 |
| `scaleTargetRef.role` | 要伸缩的角色名 |
| `status.readyReplicas` | 镜像自 RBG 角色状态 |
| `status.replicas` | 当前期望副本数 |

## HPA 集成

### 第 1 步：在角色上启用 scalingAdapter

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-cluster
spec:
  roles:
    - name: prefill
      replicas: 2
      scalingAdapter:
        enable: true
      standalonePattern:
        template:
          spec:
            containers:
              - name: prefill
                image: inference:latest
                ports:
                  - containerPort: 8080
                resources:
                  requests:
                    cpu: "1"
                    memory: "2Gi"

    - name: decode
      replicas: 4
      scalingAdapter:
        enable: true
      standalonePattern:
        template:
          spec:
            containers:
              - name: decode
                image: inference:latest
                ports:
                  - containerPort: 8081
                resources:
                  requests:
                    cpu: "2"
                    memory: "4Gi"
```

### 第 2 步：创建以伸缩适配器为目标的 HPA

**注意**：当 `scalingAdapter.enable` 为 true 时，控制器会自动创建 RoleBasedGroupScalingAdapter，你只需创建 HPA。

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: prefill-hpa
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: inference-cluster-prefill  # 自动生成名称：<rbg-name>-<role-name>
  minReplicas: 1
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 80
```

### 伸缩适配器命名规则

自动创建的伸缩适配器遵循以下命名模式：
- `<rbg-name>-<role-name>`
- 示例：RBG "inference-cluster" 中角色 "prefill" 的适配器为 `inference-cluster-prefill`

## 自定义指标

HPA 可以使用来自 Prometheus 的自定义指标：

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: decode-hpa
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: inference-cluster-decode
  minReplicas: 1
  maxReplicas: 20
  metrics:
    - type: Pods
      pods:
        metric:
          name: inference_tokens_per_second
        target:
          type: AverageValue
          averageValue: "100"
```

## 多角色伸缩

PD 分离推理中，prefill 和 decode 可以独立伸缩：

```yaml
# prefill 的 HPA
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: prefill-hpa
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: inference-cluster-prefill
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          averageUtilization: 70

---
# decode 的 HPA
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: decode-hpa
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: inference-cluster-decode
  minReplicas: 4
  maxReplicas: 20
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          averageUtilization: 80
```

## 协同伸缩

对于需要一起伸缩的角色（如 prefill/decode），使用 CoordinatedPolicy：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: coordinated-scaling
spec:
  policies:
    - name: prefill-decode-sync
      roles:
        - prefill
        - decode
      strategy:
        scaling:
          maxSkew: "10%"
          progression: OrderScheduled
```

详见[协同策略](/docs/features/coordinated-policy)。

## scalingAdapter 配置项

```yaml
scalingAdapter:
  enable: true          # 为该角色启用自动伸缩
  labels:               # 伸缩适配器上的额外标签（可选）
    custom-label: value
```

控制器会自动添加以下标签：
- `rbg.workloads.x-k8s.io/group-name`：RoleBasedGroup 名称
- `rbg.workloads.x-k8s.io/role-name`：角色名称

## KEDA 集成

KEDA 可以基于外部指标（队列长度等）伸缩：

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: inference-scaler
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: inference-cluster-prefill
  minReplicaCount: 1
  maxReplicaCount: 10
  triggers:
    - type: prometheus
      metadata:
        serverAddress: http://prometheus:9090
        metricName: inference_queue_length
        threshold: "100"
```

## 示例

- [带 HPA 的伸缩适配器](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scaling/scaling-adapter-with-hpa.yaml)
- [协同伸缩](https://github.com/sgl-project/rbg/tree/main/examples/basic/coordinated-policy/coordinated-scaling.yaml)
