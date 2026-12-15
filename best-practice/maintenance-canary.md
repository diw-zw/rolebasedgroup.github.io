---
title: "Instance Retirement and Canary Releases"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Prepare three instances of single-engine

Continue with a healthy [single-node service](./standalone.md), optionally retaining [in-place strategy](./inplace-update.md) and [runtime injection](./runtime-hooks.md). Each `inference` instance still serves DeepSeek V4.1 Flash with four GPUs, TP4, and HTTP 8999. This exercise adds two replicas, retires identity 1, then canaries one member of the remaining sparse identity set. Use a test namespace, `kubectl`, and `jq`.

Reserve 12 GPUs in total (eight more than the one-instance baseline), CPU/node memory, and a model PVC supporting three simultaneous read-only mounts. Do not proceed until two surviving instances can carry the test load. If lifecycle hooks are enabled, their independent handler must be working.

Start without prior excluded ordinals or committed sparse membership. Scale to three, keeping the image, model, and Pod template unchanged:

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
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-retire.json
```

Repeat the [8999 request](./standalone.md) and record a healthy baseline. To retire instance 1, set replicas to two and exclude 1 in the same edit. This role excerpt shows the changes only; retain all other annotations, runtime references, and engine settings:

```yaml
name: inference
replicas: 2
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
  rbg.workloads.x-k8s.io/excluded-ordinals: "1"
```

This Alpha capability supports native Stateful RoleInstanceSet roles, not Stateless roles, other backends, RBGSet templates, or RBGSet-managed RBGs. No feature flag is needed, but all active controllers and CRDs must support it.

`replicas` determines the retained count. Exclusions prioritize scale-down victims and skip identities during later scale-up. Changing exclusions at fixed replicas does not replace instances. Scale-down removes only the required count: excluded members first, highest ordinal first within each priority.

<BestPracticeDiagram kind="retire" />

Figure: The three outer boxes show the initial state, selected scale-down, and subsequent scale-up; arrows connect stages. Each stage shows the replica count and exclusions above, with the RoleInstanceSet (RIS) configuration below. Numbers are instance identities, not positions in a dense array. After target commitment, confirm instance 1 has exited, requests have drained, and devices have been released before scaling up.

## Wait for commitment before scaling back up

The patch reads and preserves existing role annotations:

```bash
kubectl patch rbg single-engine --type=json -p="$(kubectl get rbg single-engine -o json | jq -c '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"add",path:"/spec/roles/0/annotations",value:((.spec.roles[0].annotations // {}) + {"rbg.workloads.x-k8s.io/role-instance-pattern":"Stateful","rbg.workloads.x-k8s.io/excluded-ordinals":"1"})},
  {op:"replace",path:"/spec/roles/0/replicas",value:2}
]')"
kubectl get roleinstanceset single-engine-inference -o yaml
kubectl get roleinstance -l 'rbg.workloads.x-k8s.io/group-name=single-engine,rbg.workloads.x-k8s.io/role-name=inference'
```

Child RoleInstanceSet `spec.replicas: 2` and `rbg.workloads.x-k8s.io/committed-skip-ordinals: "1"` indicate target commitment, not completed retirement. Wait for instance 1 and its Pod to disappear, verify drain/device release, and compare the surviving Pod UIDs against `single-before-retire.json`. Then scale to three while retaining exclusions; the target becomes `[0,2,3]`:

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

Wait for Pod 3 to exist, stop the watch, then:

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-2 pod/single-engine-inference-3 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o wide
```

Instance 1 must remain absent. Rapid scale-down/scale-up edits can coalesce without retiring instance 1.

Desired capacity falls during scale-down, and added instances still load models. Check remaining serving capacity and wait for old members to release devices if replacements need them. Use [deletion hooks](./runtime-hooks.md) for traffic removal, drain, data migration, and volume cleanup.

`committed-skip-ordinals` is controller-owned committed membership, not a copy of input. Do not edit it directly. Removing role exclusions stops future exclusion-based selection but retains existing sparse membership. Follow [selective scale-down](/docs/features/selective-scale-down) to restore compatible dense membership before downgrade.

## Upgrade one instance first

A canary runs new configuration on a small subset. For `[0,2,3]`, this role excerpt retains the first two sorted positions and makes instance 3 eligible:

```yaml
name: inference
replicas: 3
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
  rbg.workloads.x-k8s.io/excluded-ordinals: "1"
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    partition: 2
    maxUnavailable: 1
```

Save the healthy three-instance configuration and submit the canary image together with partition 2. Replace the image value with a tested immutable GPU SGLang image compatible with the same model; this is an image-only canary:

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

Wait for instance 3's actual image/container restart and readiness; do not treat an old Ready condition as completion. `partition` counts sorted positions, not raw ordinals. At one, instances 2 and 3 become eligible; at zero, all do. Partition does not set a canary traffic percentage: use Router targeting or an independent instance endpoint.

Also inspect `paused`, role unavailability budgets, and `CoordinatedPolicy` rollout constraints. Eligibility does not guarantee immediate update.

<BestPracticeDiagram kind="canary" />

Figure: Green cells labelled Eligible may update; Retain cells keep their configuration. For `[0,2,3]`, the partition boundary is based on sorted position, not raw ordinal. Eligibility neither guarantees immediate rollout nor assigns a traffic percentage.

## Validate and expand

Compare revisions, Pod images, and readiness: instances 0 and 2 should retain their old image while 3 uses the new one. Forward directly to the canary, keeping this terminal open:

```bash
kubectl port-forward pod/single-engine-inference-3 19003:8999
```

In another terminal:

```bash
curl -fsS http://127.0.0.1:19003/health
curl -fsS http://127.0.0.1:19003/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":256,"temperature":0}'
```

Compare with the same request sent directly to instance 0 on another local port. Check answers, errors, first-token latency, and output-token intervals. The normal Service can route to any ready replica, including the canary; it does not isolate production traffic or set a percentage. Use only test traffic here, or configure an independent traffic selector before production canaries.

After acceptance, expand one step at a time:

```bash
kubectl patch rbg single-engine --type=json -p='[{"op":"test","path":"/spec/roles/0/name","value":"inference"},{"op":"replace","path":"/spec/roles/0/rolloutStrategy/rollingUpdate/partition","value":1}]'
```

Verify instance 2's new image and requests before changing partition to zero for instance 0. On any failure, retain the partition and follow [pause and rollback](./rollback.md).

For cleanup, return to one healthy instance only after stopping test load and draining the others; preserve excluded ordinal 1 until the committed membership is understood. Removing the input does not make membership dense. If all three are retained, update `single-engine.yaml` with the accepted image, replicas, exclusions, and strategy. Keep `single-before-canary.json` for the next chapter.

References: [Stateful selective scale-down](/docs/features/selective-scale-down), [rolling update practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/03-configuring-rolling-updates.md), [update strategies](/docs/features/update-strategy).
