---
title: "Coordinated Scaling and Updates"
---

## Introduction

Start from a healthy [PD disaggregation](./pd-discovery.md) deployment: Prefill and Decode each have one four-GPU TP4 Pod, and the Router serves clients on port 8000. Keep the shared `pd-engine` RoleTemplate, model paths, RDMA configuration, and ports unchanged. This exercise scales both engine roles from one to two instances and leaves the Router at one.

The problem this chapter addresses is timing. If Prefill scales out quickly while Decode cannot obtain resources, the new Prefill capacity cannot process requests end to end; it merely holds GPUs while waiting for its partner role. A `CoordinatedPolicy` bounds how far the roles can drift from each other during creation, scale-out, and updates.

Prepare the cluster for both sides of the operation: 16 GPUs in total (eight more than the base deployment), two additional RDMA allocations, sufficient CPU and node memory, and storage that supports four simultaneous read-only mounts. Use a test namespace with `kubectl` and `jq`, and disable competing autoscaling or GitOps writes during the exercise. Before changing replicas, record one successful request through the preceding chapter's port-forward so you have a known-good baseline.

The policy below uses `50%` to accommodate one instance out of a target of two. It is an exercise value, not a production recommendation.

## Policy binding and configuration

This complete policy targets an existing RBG with `prefill` and `decode` roles. Binding follows three rules: the policy and RBG names must match, their namespaces must match, and at most one policy can bind to an RBG. The RBG does not need a reference to the policy.

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: pd-inference
spec:
  policies:
    - name: pd
      roles: [prefill, decode]
      strategy:
        scaling:
          maxSkew: "50%"
          progression: OrderReady
        rollingUpdate:
          maxSkew: "50%"
          maxUnavailable: 1
```

| Setting | Scope and trade-off |
| --- | --- |
| `scaling.maxSkew` | Percentage skew during initial creation and scale-out, not scale-in |
| `scaling.progression: OrderScheduled` | Advance after scheduling; models may still be loading |
| `scaling.progression: OrderReady` | Wait for readiness; slow startup or failed probes block subsequent batches |
| `rollingUpdate.maxSkew` | Update-progress skew; consider replica counts and the impact of one instance |
| `rollingUpdate.maxUnavailable` | Overrides each coordinated role's unavailable budget; not a shared global budget |

The percentages become concrete with two target instances per role. One ready instance is 50% progress; two are 100%. `OrderReady` tells RBG to wait for the current batch to become ready before allowing more instances. Because instance counts are discrete, observe the actual batches RBG creates rather than expecting the ratio to be exact at every moment.

Before production use, also inspect `partition`, `paused`, and each role's rollout settings. Policy-level availability and partition constraints change the constraints a role ultimately follows. See [coordinated policies](/docs/features/coordinated-policy).

## Apply the policy, then change both targets

Save the complete policy as `pd-coordination.yaml`. Apply it before changing the RBG target so the new constraints exist before the scale-out starts. The patch commands use the preceding manifest's role order (Prefill, Decode, Router); the `test` operations intentionally reject the patch if that order differs, rather than modifying another role by mistake. Do not use a merge patch with a partial `roles` array.

```bash
kubectl get rbg pd-inference -o yaml > pd-before-scale.yaml
kubectl apply -f pd-coordination.yaml
kubectl patch rbg pd-inference --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"prefill"},
  {"op":"test","path":"/spec/roles/1/name","value":"decode"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":2},
  {"op":"replace","path":"/spec/roles/1/replicas","value":2}
]'
kubectl get roleinstanceset -l rbg.workloads.x-k8s.io/group-name=pd-inference -w
```

Stop watching when both child sets reach two desired instances. Then wait for all four engine Pods:

```bash
kubectl wait --for=condition=Ready pod/pd-inference-prefill-0 pod/pd-inference-prefill-1 pod/pd-inference-decode-0 pod/pd-inference-decode-1 --timeout=30m
kubectl get configmap pd-inference -o yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -o wide
```

When the rollout finishes, confirm that:

1. Four engine Pods each request four GPUs, with unchanged TP4 arguments.
2. The discovery file contains all four addresses.
3. The Router is still ready.

If progress stops, resist the first instinct to loosen the policy. Inspect child desired counts, Pending or NotReady Pods, GPU and RDMA allocations, probes, and events first. The policy may be exposing a real resource or readiness problem.

The base Router uses fixed role DNS endpoints. Scaling the RBG does not make that Router automatically register every DNS answer. Read `/etc/rbg/config.yaml` in the Router Pod, then use your Router version's tested backend configuration, registration, or reload procedure to include each ready instance. Check the Router's backend list and per-instance request logs before calling the added capacity usable. If discovery refresh has not been implemented, keep this exercise to scheduling and readiness verification and scale back; do not claim a traffic-capacity increase.

## Optional: group scheduling

Sometimes the problem is not role skew but admission: one role receives resources while the other remains queued, and neither can make progress. For group resource admission, add this `strategy` excerpt after installing compatible Volcano (the reference example uses 1.14 or later) and configuring workload scheduling:

```yaml
scheduling:
  gang:
    minReplicas:
      prefill: 1
      decode: 1
```

Counts refer to role instances; calculate multi-Pod resource totals by counting all members. RBG expresses the requirement through PodGroups, while the scheduler decides placement. Coordination does not create resources or fix topology and network configuration.

## Validation

```bash
kubectl get coordinatedpolicy pd-inference -o yaml
kubectl get rbg pd-inference -o yaml
kubectl get roleinstanceset -l rbg.workloads.x-k8s.io/group-name=pd-inference
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -o wide
kubectl get events --sort-by=.lastTimestamp
```

Repeat the [PD request](./pd-discovery.md) through Router, confirm successful Mooncake transfers, and verify new instances receive requests after backend refresh. With Gang scheduling, also inspect `podgroups.scheduling.volcano.sh` and scheduler events.

## Return to the one-plus-one baseline

Stop test load before changing the target. Drain the added instances through the configured Router or runtime procedure, then reduce both targets:

```bash
kubectl patch rbg pd-inference --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"prefill"},
  {"op":"test","path":"/spec/roles/1/name","value":"decode"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":1},
  {"op":"replace","path":"/spec/roles/1/replicas","value":1}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -w
```

Wait for the added Pods to exit and their GPUs to be released, restore the Router's base backend configuration, and repeat the request. This matters because scaling coordination constrains scale-out and updates, not scale-in. In the preceding Mooncake setup, a Decode restart can require a Prefill restart; use the tested cross-role recovery procedure rather than assuming the policy performs it. If you decide to retain the new target, write it back to the source manifest, or a later apply may overwrite the experiment.

References: [coordination practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/07-configuring-coordinated-policy.md), [rolling updates](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/03-configuring-rolling-updates.md), [Gang scheduling](/docs/features/gang-scheduling).
