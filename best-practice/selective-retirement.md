---
title: "Selective Instance Retirement"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Continue with a healthy [single-node service](./standalone.md), optionally retaining [in-place strategy](./inplace-update.md) and [runtime injection](./runtime-hooks.md). Each `inference` instance still serves DeepSeek V4.1 Flash with four GPUs, TP4, and HTTP 8999.

This chapter addresses an operational incident, not a release. When a specific instance or its node behaves abnormally, the default scale-down order does not necessarily select that instance. Selective retirement lets the team name the ordinal to remove, wait for it to finish draining, and control which identity is skipped when capacity is later restored.

Reserve 12 GPUs in total (eight more than the one-instance baseline), CPU and node memory, and a model PVC that supports three simultaneous read-only mounts. Do not proceed until two surviving instances can carry the test load. If lifecycle hooks are enabled, confirm that their independent handler is working. Use a test namespace with `kubectl` and `jq`.

Start without prior excluded ordinals or committed sparse membership, and scale to three instances while keeping the image, model, and Pod template unchanged:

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

Repeat the [8999 request](./standalone.md) and record a healthy baseline.

## Retire a chosen identity

To retire instance 1, set the replica count to two and exclude ordinal 1 in the same edit; changing them one after the other would first remove a different, unspecified member. This role excerpt shows only the changes; retain all other annotations, runtime references, and engine settings:

```yaml
name: inference
replicas: 2
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
  rbg.workloads.x-k8s.io/excluded-ordinals: "1"
```

This Alpha capability supports native Stateful RoleInstanceSet roles, not Stateless roles, other backends, RBGSet templates, or RBGSet-managed RBGs. No feature flag is required, but all active controllers and CRDs must support it.

The two fields answer different questions. `replicas` determines how many instances are retained. Exclusions choose which identities are removed first and which identities are skipped when scaling back up. Changing exclusions at a fixed replica count does not replace instances. Scale-down removes only the required number: excluded members first, and the highest ordinal first within each priority.

<BestPracticeDiagram kind="retire" />

Figure: The three outer boxes show the initial state, selected scale-down, and subsequent scale-up; arrows connect stages. Each stage shows the replica count and exclusions above, with the RoleInstanceSet (RIS) configuration below. Numbers are instance identities, not positions in a dense array. After target commitment, confirm instance 1 has exited, requests have drained, and devices have been released before scaling up.

## Wait for commitment before restoring capacity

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

When the child RoleInstanceSet shows `spec.replicas: 2` and `rbg.workloads.x-k8s.io/committed-skip-ordinals: "1"`, the controller has committed the target membership. That is not the same as completed retirement. Wait for instance 1 and its Pod to disappear, verify drain and device release, and compare the surviving Pod UIDs with `single-before-retire.json`.

If the removed instance was unhealthy because of its node, this is also the point to confirm that the node is repaired or cordoned before new capacity is allowed there. Removing the instance does not repair the node or prevent the scheduler from using it again.

## Return to dense membership

For the later release exercises, restore a dense three-instance set. First remove the exclusion, which stops future exclusion-based selection:

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"remove","path":"/spec/roles/0/annotations/rbg.workloads.x-k8s.io/excluded-ordinals"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
```

Removing the input exclusion does not make existing sparse membership dense. Follow [selective scale-down](/docs/features/selective-scale-down) when the committed membership must be restored for downgrade or migration. After the membership is dense, verify that identities `[0,1,2]` exist and are Ready.

For cleanup, return to one healthy instance only after stopping test load and draining the others. Use [deletion hooks](./runtime-hooks.md) for traffic removal, drain, data migration, and volume cleanup.

References: [Stateful selective scale-down](/docs/features/selective-scale-down), [runtime integration](./runtime-hooks.md), [single-instance deployment](./standalone.md).
