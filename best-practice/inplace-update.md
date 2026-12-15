---
title: "In-Place Updates and Scheduling"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Continue from [single-node deployment](./standalone.md): `single-engine`, role `inference`, one four-GPU TP4 Pod, DeepSeek V4.1 Flash, and HTTP 8999. This chapter changes only the engine image; the command, arguments, model PVC, volumes, probes, and resource requests stay the same. Use a test namespace and a second GPU SGLang image already checked against the same model and hardware.

The reason to configure an in-place update is to keep using artifacts already stored on the node. If the Pod is replaced and rescheduled elsewhere, weights on a host path, page cache, and compiled artifacts may no longer be reachable, and the engine must prepare them again. In-place update keeps the Pod on its node and restarts the container instead of replacing the whole Pod.

This does not make image pulls disappear. Kubernetes still pulls the new image according to the image reference and pull policy; if the node does not have it, the download still happens. Use [pre-deployment warmup](./warmup.md) when image download time itself is the problem. The other trade-off is service continuity: in-place means the same Pod restarts its container; it does not mean the engine process or GPU-resident cache survives.

With one replica and zero surge, there is no serving redundancy. A container restart interrupts service even when the Pod UID is retained. If uninterrupted traffic is required, first add a healthy second replica (eight GPUs total and a PVC supporting concurrent mounts) and confirm one replica can carry the load.

Apply this strategy to the existing role, retaining its complete pattern and template:

```yaml
name: inference
replicas: 1
annotations:
  rbg.workloads.x-k8s.io/role-inplace-scheduling: Preferred
  rbg.workloads.x-k8s.io/role-inplace-scheduling-granularity: Pod
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    maxUnavailable: 1
    maxSurge: 0
    inPlaceUpdateStrategy:
      gracePeriodSeconds: 30
```

Save the old image before changing anything. Then apply only the role-level strategy settings, so rollout behavior is in place before the image revision is submitted. These JSON Patch operations assume the preceding chapter's single role; `test` rejects a different role:

```bash
export BASE_IMAGE="$(kubectl get rbg single-engine -o jsonpath='{.spec.roles[0].standalonePattern.template.spec.containers[0].image}')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-update.json
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"add","path":"/spec/roles/0/annotations","value":{"rbg.workloads.x-k8s.io/role-inplace-scheduling":"Preferred","rbg.workloads.x-k8s.io/role-inplace-scheduling-granularity":"Pod"}},
  {"op":"add","path":"/spec/roles/0/rolloutStrategy","value":{"type":"RollingUpdate","rollingUpdate":{"type":"InPlaceIfPossible","maxUnavailable":1,"maxSurge":0,"inPlaceUpdateStrategy":{"gracePeriodSeconds":30}}}}
]'
```

The base manifest has no role annotations. If yours already has annotations, preserve them in the patch rather than replacing the whole map. Also note that adding the strategy can itself create a configuration revision; let that revision settle before submitting the image change.

<BestPracticeDiagram kind="inplace" />

Figure: U1/U2 are different Pod UIDs; v1/v2 are image versions. The first path preserves Pod identity but restarts containers. The second changes Pod identity and can reuse the old node's files when placement succeeds; neither path guarantees process or GPU cache retention.

## Update path and capacity budget

- `InPlaceIfPossible` retains the Pod for supported image changes and restarts containers; unsupported changes fall back to replacement.
- Plan for replacement when changing arguments, environment variables, volumes, ports, resources, or container membership.
- `RecreatePod` explicitly chooses replacement. Do not use deprecated `InPlaceOnly`.
- `maxUnavailable: 1` limits unavailable instances; count the capacity of a whole multi-Pod instance.
- `maxSurge: 0` avoids extra instances. Positive surge requires spare devices and memory and backend support.

Before an in-place update, the controller uses a Readiness Gate to stop normal ready-endpoint routing, waits `gracePeriodSeconds`, and then changes the image. Thirty seconds is illustrative; choose it from request duration, Router behavior, and retry policy. Do not treat the timer as proof of application-level draining. It does not replace deletion-time `terminationGracePeriodSeconds` or [lifecycle hooks](./runtime-hooks.md).

## Placement trade-offs

| Setting | Behavior |
| --- | --- |
| `Preferred` | Prefer historical nodes, allow alternatives for resource shortage or failure |
| `Required` | Require historical nodes; Pods can remain Pending when those nodes are unavailable |
| `Pod` granularity | Stable members return to their own historical nodes, useful for per-member shards |
| `Component` granularity | Interchangeable members use a component's historical node set |

Placement settings improve the chance of reuse; they do not create it. Weights, page cache, and persisted compilation files help only if they still exist at matching paths and with compatible versions. Process-local KV Cache, GPU-resident cache, and GPU contexts are not guaranteed to survive a container restart, and shared-cache reuse requires engine support.

## Change the image and observe the restart

Use a tested immutable tag or digest for the new image; do not substitute an unrelated example image. `jq` generates the JSON-safe patch from the shell variable:

```bash
export NEW_IMAGE='YOUR_TESTED_SGLANG_GPU_IMAGE'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-update.json
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$NEW_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

Observe both the new image and a completed container restart before stopping the watch. A Ready condition printed immediately after submission may still describe the old container, so use the checks below rather than stopping at the first green status:

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-after-update.json
jq -r '.items[] | [.metadata.name,.metadata.uid,.spec.nodeName,.spec.containers[0].image,.status.containerStatuses[0].imageID,.status.containerStatuses[0].restartCount] | @tsv' single-before-update.json single-after-update.json
kubectl get roleinstance single-engine-inference-0 -o yaml
kubectl logs single-engine-inference-0 -c engine --tail=200
```

For a supported image-only update, the expected result is an unchanged Pod UID and node, with a new container image ID and a restart count increase. Restart port-forward if needed and repeat [the 8999 health and chat requests](./standalone.md). Check errors, answer quality, model startup time, and Time To First Token (TTFT). UID retention by itself proves neither readiness nor cache reuse.

## Revert a failed image update

Do not continue to the canary exercise with a failing baseline. Restore the image saved before the experiment:

```bash
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$BASE_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
```

Confirm the old image actually restarts and becomes Ready, then repeat the same requests. If rollback is blocked, use [pause and rollback](./rollback.md). Once the update is accepted, write the image and strategy back into `single-engine.yaml`, or a later apply may revert the exercise. The next chapters reuse this healthy workload without changing its model or four-GPU topology.

References: [in-place update and scheduling practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/04-configuring-inplace-update-and-scheduling-policies.md), [update strategies](/docs/features/update-strategy).
