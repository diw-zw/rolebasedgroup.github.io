---
title: "Dynamic Ports and Component Discovery"
---

## Introduction

The problem starts with `hostNetwork: true`. Such Pods share a node's network namespace, so if every instance listens on a fixed port, two members placed on one node can collide and one will fail to start. RBG's answer is a port allocator: it reserves a value from a configured range and injects it as an environment variable.

The allocator only supplies the value. The application must read that variable and use it in its own launch arguments; RBG does not rewrite engine configuration. This chapter therefore covers both sides: reserving the range, and changing the command to consume the injected variable.

Helm values excerpt; upgrade using the release's full configuration:

```yaml
controller:
  features:
    portAllocator:
      enabled: true
      strategy: random
      startPort: 20000
      portRange: 1000
```

The example range is 20000–20999. Before enabling it, coordinate with platform administrators so the range does not overlap node processes, NodePorts, other workloads, or firewall restrictions. Later, watch for exhaustion and random collisions through events, Pending Pods, and scheduling results.

Shared Pod template `spec` excerpt:

```yaml
hostNetwork: true
dnsPolicy: ClusterFirstWithHostNet
```

## Leader allocation and Worker reference

In a Leader/Worker instance, the natural design is for the Leader to request the port and Workers to reference the Leader's value, so all members agree without a fixed number. Place this under `leaderWorkerPattern`, retaining size, shared template, and existing patches:

```yaml
leaderTemplatePatch:
  metadata:
    annotations:
      rolebasedgroup.workloads.x-k8s.io/port-allocator: |
        {"allocations":[{"name":"dist-init","env":"DIST_INIT_PORT","scope":"PodScoped"}]}
workerTemplatePatch:
  metadata:
    annotations:
      rolebasedgroup.workloads.x-k8s.io/port-allocator: |
        {"references":[{"env":"DIST_INIT_PORT","from":"inference.leader.dist-init"}]}
```

Then replace fixed port 29500 in every member's initialization arguments:

```yaml
args:
  - --dist-init-addr
  - $(RBG_LWP_LEADER_ADDRESS):$(DIST_INIT_PORT)
```

Combine this excerpt with the complete model, parallelism, and membership arguments. Kubernetes `args` uses `$(VAR)` expansion; `sh -c` uses shell `${VAR}`.

`allocations.name` identifies a logical port and `env` names its variable. `PodScoped` allocates independently per Pod; `RoleScoped` shares one value for the role's component. Independent listeners on the same node need PodScoped ports.

The reference format looks broad but is deliberately narrow. `references.from` has the format `role.component.port`, but lookup is restricted to the current RoleInstance and ignores the role segment; it cannot reference another role. Lookup first checks the target component's first Pod's PodScoped port, then its RoleScoped port. Workers here receive their own instance's Leader initialization port, which is exactly what a distributed initialization group needs.

For scheduling, the allocator declares `containerPort` on the allocating Pod's first container and a matching `hostPort` under hostNetwork. Keep the engine as the first container and inspect the rendered Pods. Even then, an undeclared node process can occupy a port, so reread the allocated values after member replacement.

## Discover custom-component addresses and ports

With custom components, the consumer often needs both an address and a port. A consumer under `customComponentsPattern` can use this component-level annotation. It assumes a `leader` component in the same instance allocating `leader-grpc`:

```yaml
annotations:
  rolebasedgroup.workloads.x-k8s.io/component-discovery: |
    {
      "addressRefs": [{"env":"LEADER_ADDR","component":"leader","index":0}],
      "portRefs": [{"env":"LEADER_GRPC_PORT","component":"leader","portName":"leader-grpc","index":0}]
    }
```

`addressRefs` injects a target Pod's fully qualified domain name; `index` is the member index within that component, defaulting to zero. `portRefs` uses the allocation's logical name, checking the indexed PodScoped port before falling back to RoleScoped. The consumer must pass the resulting values to its own command—discovery does not configure the process for you.

Discovery stays within one instance, and a resolvable domain name does not establish readiness. Configure component Service or DNS identity, creation dependencies, and connection retries. To discover across roles, use [role Services and topology files](./pd-discovery.md).

## Validation

After applying these settings to `multi-engine` from the [multi-node instance example](./multi-node.md), verify the contract rather than only the objects:

```bash
kubectl exec multi-engine-inference-0-0 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl exec multi-engine-inference-0-1 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl get pod multi-engine-inference-0-0 -o yaml
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl get events --sort-by=.lastTimestamp
```

Check that the members report matching initialization endpoints, that the Leader actually listens on the allocated value, and that declared and injected ports agree. Then test the harder cases: multiple instances sharing nodes and member replacement. Finally, remember the boundary of this feature—a dynamic initialization port does not fix collisions on other fixed engine ports such as HTTP; plan those separately.

References: [ports and discovery practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/05-port-allocation-and-service-discovery.md), [custom components](/docs/features/patterns), [variables](/docs/reference/variables).
