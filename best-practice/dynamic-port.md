---
title: "Dynamic Ports and Component Discovery"
---

## Reserve ports for hostNetwork

`hostNetwork: true` Pods share a node's network namespace and can collide on fixed listening ports. RBG allocates ports from a configured range and injects environment variables. Applications must use those values; allocation does not rewrite engine configuration.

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

The example range is 20000–20999. Coordinate with platform administrators to avoid node processes, NodePorts, other workloads, and firewall restrictions. Observe exhaustion and random collisions through events, Pending Pods, and scheduling results.

Shared Pod template `spec` excerpt:

```yaml
hostNetwork: true
dnsPolicy: ClusterFirstWithHostNet
```

## Leader allocation, Worker reference

Place this under `leaderWorkerPattern`, retaining size, shared template, and existing patches:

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

Replace fixed port 29500 in every member's initialization arguments:

```yaml
args:
  - --dist-init-addr
  - $(RBG_LWP_LEADER_ADDRESS):$(DIST_INIT_PORT)
```

Combine this excerpt with complete model, parallelism, and membership arguments. Kubernetes `args` uses `$(VAR)` expansion; `sh -c` uses shell `${VAR}`.

`allocations.name` identifies a logical port and `env` names its variable. `PodScoped` allocates independently per Pod; `RoleScoped` shares one value for the role's component. Independent listeners on the same node need PodScoped ports.

`references.from` has the format `role.component.port`, but lookup is restricted to the current RoleInstance and ignores the role segment. It cannot reference another role. Lookup first checks the target component's first Pod's PodScoped port, then its RoleScoped port. Workers here receive their own instance's Leader initialization port.

The allocator declares `containerPort` on the allocating Pod's first container and a matching `hostPort` under hostNetwork for scheduling. Keep the engine first and inspect rendered Pods. Undeclared node processes can still occupy a port; reread allocated values after replacement.

## Discover custom-component addresses and ports

A consumer under `customComponentsPattern` can use this component-level annotation. It assumes a `leader` component in the same instance allocating `leader-grpc`:

```yaml
annotations:
  rolebasedgroup.workloads.x-k8s.io/component-discovery: |
    {
      "addressRefs": [{"env":"LEADER_ADDR","component":"leader","index":0}],
      "portRefs": [{"env":"LEADER_GRPC_PORT","component":"leader","portName":"leader-grpc","index":0}]
    }
```

`addressRefs` injects a target Pod's fully qualified domain name. `index` is the member index within that component, default zero. `portRefs` uses the allocation's logical name, checking the indexed PodScoped port before RoleScoped fallback. The consumer must pass the resulting values to its own command.

Discovery stays within one instance. A constructed domain name does not establish readiness: configure component Service/DNS identity, creation dependencies, and connection retries. Use [role Services and topology files](./pd-discovery.md) across roles.

## Validation

After applying these settings to `multi-engine` from the [multi-node deployment example](./multi-node.md):

```bash
kubectl exec multi-engine-inference-0-0 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl exec multi-engine-inference-0-1 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl get pod multi-engine-inference-0-0 -o yaml
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl get events --sort-by=.lastTimestamp
```

Check matching initialization endpoints, actual listeners, and declared/injected ports. Test multiple instances sharing nodes and member replacement. A dynamic initialization port does not fix collisions on other fixed engine ports such as HTTP; plan them separately.

References: [ports and discovery practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/05-port-allocation-and-service-discovery.md), [custom components](/docs/features/patterns), [variables](/docs/reference/variables).
