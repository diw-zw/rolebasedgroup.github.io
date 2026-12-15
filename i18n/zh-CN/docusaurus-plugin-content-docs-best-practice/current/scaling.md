---
title: "手动与自动扩缩容"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 先确定各角色的目标容量

Prefill 从 2 扩到 6、Decode 从 1 扩到 3，是两个角色各自的容量决策。每增加一个 `replicas` 都增加一个完整实例，实例内的 Pod 数和设备需求保持不变。资源规划按实例数乘以每实例设备、CPU 和内存，再考虑滚动更新及恢复的余量。

角色 `replicas` 分别设为 6 和 3；同名 `CoordinatedPolicy` 的 `scaling` 配置限制分批进度，参考[协同策略](./coordination.md)。`maxSkew` 比较各自相对目标的进度，离散副本不能承诺每个时刻严格保持 2:1。缩容不受此扩容策略约束，需要结合摘流与容量预算。

<BestPracticeDiagram kind="scaling" />

图：这是均衡推进的一条示例路径，不保证每一步都严格保持 2:1。`maxSkew` 比较各角色完成自己目标的比例，`OrderReady` 等待当前批次就绪。例如 Prefill 4/6、Decode 1/3 相差约 33 个百分点，可能阻止 Prefill 继续扩容。

## 用 ScalingAdapter 暴露角色伸缩接口

在目标角色上启用以下配置，保留完整 Pattern 和模板：

```yaml
name: decode
scalingAdapter:
  enable: true
```

控制器自动创建 `RoleBasedGroupScalingAdapter`，名称为 `<rbg-name>-<role-name>`。HPA（Horizontal Pod Autoscaler，水平 Pod 自动扩缩容器）通过 Adapter 的 scale 子资源写入角色副本目标。Adapter 是接口，不负责计算目标。

一个角色应只有一个自动副本决策来源。不要同时用手工清单持续覆盖 `replicas`、多个 HPA/KEDA 或 Planner 管理同一角色；在 GitOps 中明确该字段的归属。

## KEDA 按运行请求数调整 Decode

KEDA（Kubernetes Event-driven Autoscaling）从 Prometheus 查询指标并创建 HPA。下面是完整 ScaledObject 结构，要求先启用 `pd-inference` 的 Decode Adapter，并安装 KEDA 与 Prometheus。替换 Prometheus 地址和查询中的标签，资源与业务放在同一命名空间：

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

这里查询的是 Decode 运行请求总数，`AverageValue` 与阈值 8 表达每实例平均 8 个运行请求的目标；阈值需由实际吞吐和延迟测试确定，不是通用推荐。采集配置必须把 Pod 的命名空间、RBG、角色映射成上述指标标签，并确认查询返回单一标量或单条结果。

15 秒轮询和 300 秒缩容稳定窗口都是示例。窗口只能缓解副本抖动，不能替代删除前排空。查询无数据与零负载不同，不能把采集失联直接当成可以缩容。上下限需要满足 Gang 最小实例数、设备容量、模型加载时间和可接受延迟。

## 用 rbg-planner 评估延迟目标

rbg-planner 是独立的容量规划扩展，不是 RBG 自带的控制器。它结合引擎指标与性能数据估计 Prefill、Decode 的目标副本数。需先安装相应 CRD 和控制器；以下是 AutoScaler 节选，性能采样和预测参数需按对应版本的配置补齐：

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

AutoScaler 与目标 RBG 同名同命名空间。替换模型名称并提供相符的性能数据；500 毫秒首 token 延迟（TTFT）与 50 毫秒 token 间延迟（ITL）仅是示例目标。Prefill 和 Decode 的副本边界分别规划，不要求相同。

先用 `dryRun: true` 比较建议与实际请求长度、负载、错误率和延迟；确认后再选择是否自动执行。启用执行前移除同角色其他自动容量写入源，核对缩容、协同策略及调度下限。

## 验证整条控制链

```bash
kubectl get rolebasedgroupscalingadapter pd-inference-decode -o yaml
kubectl describe scaledobject pd-decode
kubectl get hpa
kubectl get rbg pd-inference -o yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=pd-inference
```

分开检查指标是否采集、目标是否计算、Adapter 是否写入、实例是否创建和就绪、Router 是否发现新后端。副本已增加但请求延迟不变时，检查模型加载、资源 Pending、角色配比及其他瓶颈，而不是继续无上限扩容。

延伸阅读：[自动扩缩容接口](/zh-CN/docs/features/autoscaler)、[rbg-planner](https://github.com/sgl-project/rbg-planner)、[KEDA Prometheus Scaler](https://keda.sh/docs/latest/scalers/prometheus/)、[协同扩容实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/07-configuring-coordinated-policy.md)。
