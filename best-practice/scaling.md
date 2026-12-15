---
title: "Manual and Automatic Scaling"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Decide capacity per role

Scaling Prefill from two to six and Decode from one to three expresses two role-specific capacity decisions. Each `replicas` increment adds a complete instance with unchanged internal Pod composition. Budget devices, CPU, and memory per instance, plus rollout and recovery headroom.

Set role targets to six and three; a same-name `CoordinatedPolicy` controls scale-out progress as described in [coordination](./coordination.md). `maxSkew` compares each role's relative progress toward its target. Discrete replicas cannot maintain an exact 2:1 ratio at every instant. This scale-out policy does not constrain scale-down; plan drain and remaining capacity separately.

<BestPracticeDiagram kind="scaling" />

Figure: This is one balanced sequence, not a guarantee of an exact 2:1 ratio at every step. `maxSkew` compares each role's fraction of its own target; `OrderReady` waits for the current batch. For example, Prefill 4/6 versus Decode 1/3 differs by about 33 percentage points and can block further Prefill scale-out.

## Expose a role's scaling interface

Enable the following on the target role, retaining its complete pattern and template:

```yaml
name: decode
scalingAdapter:
  enable: true
```

The controller creates `RoleBasedGroupScalingAdapter` named `<rbg-name>-<role-name>`. HPA (Horizontal Pod Autoscaler) writes desired role replicas through its scale subresource. The Adapter is an interface, not a capacity decision-maker.

Use one automatic replica decision source per role. Avoid declarative manifests continually overwriting `replicas`, multiple HPA/KEDA writers, or simultaneous Planner control. Define field ownership in GitOps.

## KEDA driven by running Decode requests

KEDA (Kubernetes Event-driven Autoscaling) queries Prometheus and creates HPA. This complete ScaledObject structure requires KEDA, Prometheus, and the enabled `pd-inference` Decode Adapter. Replace the Prometheus address and query labels; place it in the workload namespace:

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

The query returns total running Decode requests. `AverageValue` and threshold eight target an average of eight requests per instance, an illustrative value to determine from actual throughput and latency. Scraping must map namespace, RBG, and role into those labels. Verify the query returns one scalar or one result.

The 15-second polling interval and 300-second scale-down window are examples. Stabilization reduces replica oscillation but does not replace drain. Missing metrics differ from zero load; do not treat collection failure as permission to scale down. Bounds must satisfy Gang minimums, device availability, model loading time, and latency requirements.

## Evaluate latency targets with rbg-planner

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

AutoScaler uses the target RBG's name and namespace. Replace the model name and provide matching performance data. The 500-millisecond Time To First Token (TTFT) and 50-millisecond Inter-Token Latency (ITL) are illustrative targets. Plan Prefill and Decode replica bounds separately; they need not match.

Start with `dryRun: true` and compare recommendations with actual request lengths, load, errors, and latency. Before enabling writes, remove competing replica controllers and review drain, coordination, and scheduling minimums.

## Validate the full control chain

```bash
kubectl get rolebasedgroupscalingadapter pd-inference-decode -o yaml
kubectl describe scaledobject pd-decode
kubectl get hpa
kubectl get rbg pd-inference -o yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=pd-inference
```

Check metric collection, computed targets, Adapter writes, instance creation/readiness, and Router discovery independently. If replicas increase without latency improvement, inspect loading, Pending resources, role balance, and other bottlenecks rather than expanding without bounds.

References: [autoscaling interface](/docs/features/autoscaler), [rbg-planner](https://github.com/sgl-project/rbg-planner), [KEDA Prometheus Scaler](https://keda.sh/docs/latest/scalers/prometheus/), [coordinated scaling practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/07-configuring-coordinated-policy.md).
