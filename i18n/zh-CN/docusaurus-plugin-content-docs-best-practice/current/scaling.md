---
title: "手动与自动扩缩容"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

在自动化之前，先确定每个角色需要多少容量。Prefill 从 2 扩到 6、Decode 从 1 扩到 3 是两个独立决策，因为两个阶段的资源消耗方式不同。每增加一个 `replicas` 都增加一个完整实例，实例内的 Pod 数和设备需求保持不变；资源规划按实例数乘以每实例设备、CPU 和内存，再考虑滚动更新及恢复余量。

把角色 `replicas` 分别设为 6 和 3，并用同名 `CoordinatedPolicy` 控制扩容进度，参考[协同策略](./coordination.md)。`maxSkew` 比较的是各角色相对自己目标的进度；副本数是离散的，无法承诺每个时刻都严格保持 2:1。还要记住，这个策略只约束扩容；缩容仍需单独规划摘流和剩余容量。

<BestPracticeDiagram kind="scaling" />

图：这是均衡推进的一条示例路径，不保证每一步都严格保持 2:1。`maxSkew` 比较各角色完成自己目标的比例，`OrderReady` 等待当前批次就绪。例如 Prefill 4/6、Decode 1/3 相差约 33 个百分点，可能阻止 Prefill 继续扩容。

## 用 ScalingAdapter 暴露角色伸缩接口

在目标角色上启用以下配置，保留完整 Pattern 和模板：

```yaml
name: decode
scalingAdapter:
  enable: true
```

控制器会自动创建 `RoleBasedGroupScalingAdapter`，名称为 `<rbg-name>-<role-name>`。HPA（Horizontal Pod Autoscaler，水平 Pod 自动扩缩容器）通过 Adapter 的 scale 子资源写入角色副本目标。Adapter 只是接口：它把角色暴露给自动扩缩系统，但不决定目标值应该是多少。

## KEDA 按运行请求数调整 Decode

KEDA（Kubernetes Event-driven Autoscaling）把指标转换成 HPA。它从 Prometheus 查询数据，并创建最终写入 Adapter 的 HPA。下面是完整 ScaledObject 结构，要求先启用 `pd-inference` 的 Decode Adapter，并安装 KEDA 与 Prometheus。替换 Prometheus 地址和查询中的标签，资源与业务放在同一命名空间：

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: pd-decode
spec:
  scaleTargetRef:
    apiVersion: workloads.x-k8s.io/v1alpha2
    kind: RoleBasedGroupScalingAdapter
    name: pd-inference-decode
  pollingInterval: 15
  minReplicaCount: 2
  maxReplicaCount: 4
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleDown:
          stabilizationWindowSeconds: 300
  triggers:
    - type: prometheus
      metricType: AverageValue
      metadata:
        serverAddress: http://prometheus.monitoring.svc:9090
        query: 'sum(sglang:num_running_reqs{namespace="default",rbg_group="pd-inference",rbg_role="decode"})'
        threshold: "8"
        ignoreNullValues: "false"
```

查询返回的是 Decode 运行请求总数。配合 `AverageValue` 和阈值 8，目标是每实例平均 8 个运行请求。这个数字只是示例；请从实际吞吐和延迟测试推导自己的阈值。采集配置必须把 Pod 的命名空间、RBG、角色映射成上述指标标签，并确认查询返回单一标量或单条结果。

15 秒轮询和 300 秒缩容稳定窗口也是示例。稳定窗口只能缓解副本抖动，不能替代删除前的实例排空。查询无数据和零负载是两种情况，不能把采集失联当作可以缩容的理由。上下限需要满足 Gang 最小实例数、设备容量、模型加载时间和可接受延迟。

## 按控制目标选择 KEDA 与 rbg-planner

KEDA 的请求阈值回答的是“当前有多少工作”，rbg-planner 回答的是“多少副本能满足延迟目标”。两者不是先后步骤：可以同时使用，也可以单独使用。同时写同一个角色时，必须把两者的上下限和动作行为作为一个整体设计，否则目标副本数可能在两个控制器之间来回摆动。

rbg-planner 是独立的容量规划扩展，不是 RBG 自带的控制器，会结合引擎指标与性能数据估计 Prefill、Decode 的目标副本数。需先安装相应 CRD 和控制器；以下是 AutoScaler 节选，性能采样和预测参数需按对应版本的配置补齐：

```yaml
apiVersion: inference-extension.rolebasedgroup.io/v1alpha1
kind: AutoScaler
metadata:
  name: pd-inference
spec:
  scalingInterval: 180
  backend: sglang-pd-native
  pattern:
    pdDisaggregated:
      prefill: {roleName: prefill, minReplicas: 1, maxReplicas: 4}
      decode: {roleName: decode, minReplicas: 1, maxReplicas: 4}
  implementation:
    dynamoPlanner:
      modelName: MODEL_NAME
      sla: {ttft: 500.0, itl: 50.0}
      dryRun: true
      metrics:
        engine: sglang
        endpoint: http://prometheus.monitoring.svc:9090
```

AutoScaler 与目标 RBG 同名同命名空间。替换模型名称并提供相符的性能数据；500 毫秒首 token 延迟（TTFT）与 50 毫秒 token 间延迟（ITL）只是示例目标。Prefill 和 Decode 的副本边界分别规划，不要求相同。

先用 `dryRun: true` 比较建议值与实际请求长度、负载、错误率和延迟，确认可信后再交给它执行。与其他控制器组合时，把上下限、稳定窗口、写入节奏、排空、协同策略和调度下限放在一起核对。

## 验证整条控制链

```bash
kubectl get rolebasedgroupscalingadapter pd-inference-decode -o yaml
kubectl describe scaledobject pd-decode
kubectl get hpa
kubectl get rbg pd-inference -o yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=pd-inference
```

逐个环节检查：指标是否采集、目标是否计算、Adapter 是否写入、实例是否创建并就绪、Router 是否发现新后端。如果副本增加但延迟没有改善，检查模型加载、Pending 资源、角色配比和其他瓶颈，而不是继续无上限扩容。

延伸阅读：[自动扩缩容接口](/zh-CN/docs/features/autoscaler)、[rbg-planner](https://github.com/sgl-project/rbg-planner)、[KEDA Prometheus Scaler](https://keda.sh/docs/latest/scalers/prometheus/)、[协同扩容实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/07-configuring-coordinated-policy.md)。
