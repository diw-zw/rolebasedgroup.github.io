---
title: "Manual and Automatic Scaling"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Before automating anything, decide what each role needs. Scaling Prefill from two to six and Decode from one to three expresses two independent capacity decisions, because the two stages consume resources differently. Each `replicas` increment adds a complete instance with unchanged internal Pod composition, so budget devices, CPU, and memory per instance, plus rollout and recovery headroom.

Set the role targets to six and three, and use a same-name `CoordinatedPolicy` to control scale-out progress as described in [coordination](./coordination.md). `maxSkew` compares each role's relative progress toward its own target; because replicas are discrete, the deployment cannot maintain an exact 2:1 ratio at every instant. Also remember that this policy constrains scale-out only. Scale-down still needs its own drain and remaining-capacity plan.

<BestPracticeDiagram kind="scaling" />

Figure: This is one balanced sequence, not a guarantee of an exact 2:1 ratio at every step. `maxSkew` compares each role's fraction of its own target; `OrderReady` waits for the current batch. For example, Prefill 4/6 versus Decode 1/3 differs by about 33 percentage points and can block further Prefill scale-out.

## Expose a role's scaling interface

Enable the following on the target role, retaining its complete pattern and template:

```yaml
name: decode
scalingAdapter:
  enable: true
```

The controller creates a `RoleBasedGroupScalingAdapter` named `<rbg-name>-<role-name>`. HPA (Horizontal Pod Autoscaler) writes the desired role replica count through its scale subresource. The Adapter is only an interface: it exposes the role to autoscaling systems, but does not decide what the target should be.

## KEDA driven by running Decode requests

KEDA (Kubernetes Event-driven Autoscaling) turns a metric into an HPA. It queries Prometheus and creates the HPA that ultimately writes to the Adapter. This complete ScaledObject structure requires KEDA, Prometheus, and the enabled `pd-inference` Decode Adapter. Replace the Prometheus address and query labels, and place it in the workload namespace:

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

The query returns the total number of running Decode requests. With `AverageValue` and threshold eight, the target is an average of eight requests per instance. That number is illustrative; derive your own threshold from throughput and latency tests. Scraping must map namespace, RBG, and role into those labels, and the query must return one scalar or one result.

The 15-second polling interval and 300-second scale-down window are also examples. Stabilization reduces replica oscillation but does not replace draining instances before removal. Missing metrics are not the same as zero load, so do not treat a collection failure as permission to scale down. Bounds must satisfy Gang minimums, device availability, model loading time, and latency requirements.

## Use KEDA and rbg-planner according to the control target

KEDA's request-count thresholds answer "how much work is in flight", while rbg-planner answers "what replica count should meet latency targets". The two mechanisms are not sequential steps: they can be used together or separately. When both write the same role, their bounds and behavior must be designed together; otherwise the target can oscillate between the two controllers.

rbg-planner is a separate capacity-planning extension, not a bundled RBG controller. It estimates Prefill and Decode replicas from engine metrics and performance data. Install its CRDs and controller first. This AutoScaler excerpt omits version-specific profiling and prediction settings that must be supplied:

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

AutoScaler uses the target RBG's name and namespace. Replace the model name and provide matching performance data. The 500-millisecond Time To First Token (TTFT) and 50-millisecond Inter-Token Latency (ITL) are illustrative targets. Plan Prefill and Decode replica bounds separately; they do not need to match.

Start with `dryRun: true` and compare its recommendations with actual request lengths, load, errors, and latency before trusting it. When combining it with another controller, review bounds, stabilization, write cadence, drain, coordination, and scheduling minimums together.

## Validate the full control chain

```bash
kubectl get rolebasedgroupscalingadapter pd-inference-decode -o yaml
kubectl describe scaledobject pd-decode
kubectl get hpa
kubectl get rbg pd-inference -o yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=pd-inference
```

Check each link independently: metric collection, computed targets, Adapter writes, instance creation and readiness, and Router discovery. If replicas increase without latency improving, inspect model loading, Pending resources, role balance, and other bottlenecks rather than scaling without bounds.

References: [autoscaling interface](/docs/features/autoscaler), [rbg-planner](https://github.com/sgl-project/rbg-planner), [KEDA Prometheus Scaler](https://keda.sh/docs/latest/scalers/prometheus/), [coordinated scaling practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/07-configuring-coordinated-policy.md).
