---
title: "Canary Image Release"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Continue with a healthy [single-node service](./standalone.md), ideally after [the in-place update strategy](./inplace-update.md) is configured. Each `inference` instance still serves DeepSeek V4.1 Flash with four GPUs, TP4, and HTTP 8999.

This chapter is about releasing a new image. The team does not want every instance to switch at once: one instance is updated first, compared with the old version, and only then is the change expanded. Rollout `partition` provides that scope; traffic isolation is a separate concern and is configured outside the partition.

Reserve 12 GPUs in total (eight more than the one-instance baseline), CPU and node memory, and a model PVC that supports three simultaneous read-only mounts. Use a test namespace with `kubectl` and `jq`.

Scale to three instances while keeping the image, model, and Pod template unchanged:

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

Wait for Pods 0, 1, and 2 to exist, stop the watch, then wait for readiness:

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-1 pod/single-engine-inference-2 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-canary.json
```

Repeat the [8999 request](./standalone.md) and record a healthy baseline.

## Update one instance first

For dense membership `[0,1,2]`, this role excerpt retains the first two sorted positions and makes instance 2 eligible:

```yaml
name: inference
replicas: 3
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    partition: 2
    maxUnavailable: 1
```

Save the healthy three-instance configuration first, so the pre-canary state is recoverable. Then submit the canary image together with partition 2. Replace the image value with a tested immutable GPU SGLang image compatible with the same model; this is an image-only canary:

```bash
kubectl get rbg single-engine -o json > single-before-canary.json
export NEW_IMAGE='YOUR_TESTED_SGLANG_GPU_IMAGE'
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$NEW_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"add",path:"/spec/roles/0/rolloutStrategy",value:{type:"RollingUpdate",rollingUpdate:{type:"InPlaceIfPossible",partition:2,maxUnavailable:1,maxSurge:0,inPlaceUpdateStrategy:{gracePeriodSeconds:30}}}},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,IMAGE:.spec.containers[*].image'
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
```

Wait for instance 2's actual image, container restart, and readiness; do not treat an old Ready condition as completion. When interpreting `partition`, count sorted positions rather than raw ordinals: at one, instances 1 and 2 become eligible; at zero, all do. Partition also does not set a canary traffic percentage. To control which requests reach the canary, use Router targeting or an independent instance endpoint.

Also inspect `paused`, role unavailability budgets, and `CoordinatedPolicy` rollout constraints. Becoming eligible does not guarantee an immediate update.

<BestPracticeDiagram kind="canary" />

Figure: Green cells labelled Eligible may update; Retain cells keep their configuration. For `[0,1,2]`, the partition boundary is based on sorted position, not raw ordinal. Eligibility neither guarantees immediate rollout nor assigns a traffic percentage.

## Validate and expand

First compare revisions, Pod images, and readiness: instances 0 and 1 should retain the old image while instance 2 uses the new one. Then forward directly to the canary, keeping this terminal open:

```bash
kubectl port-forward pod/single-engine-inference-2 19002:8999
```

In another terminal:

```bash
curl -fsS http://127.0.0.1:19002/health
curl -fsS http://127.0.0.1:19002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":256,"temperature":0}'
```

Send the same request directly to instance 0 on another local port and compare answers, errors, first-token latency, and output-token intervals. Keep in mind that the normal Service can route to any ready replica, including the canary; it does not isolate production traffic or set a percentage. Use only test traffic here, or configure an independent traffic selector before running production canaries.

After acceptance, expand one step at a time:

```bash
kubectl patch rbg single-engine --type=json -p='[{"op":"test",path:"/spec/roles/0/name",value:"inference"},{"op":"replace","path":"/spec/roles/0/rolloutStrategy/rollingUpdate/partition","value":1}]'
```

Verify instance 1's new image and requests before changing the partition to zero for instance 0. If any check fails, retain the current partition and follow [pause and rollback](./rollback.md).

For cleanup, return to one healthy instance only after stopping test load and draining the others. If all three instances are retained, update `single-engine.yaml` with the accepted image, replicas, and strategy. Keep `single-before-canary.json` for the next chapter.

References: [rolling update practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/03-configuring-rolling-updates.md), [update strategies](/docs/features/update-strategy), [release pause and rollback](./rollback.md).
