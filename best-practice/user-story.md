---
id: index
title: "Best Practices Overview"
sidebar_label: "Overview"
slug: /
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

These practices are for inference developers and platform engineers who know how Kubernetes Pods, Services, and scheduling work. Rather than listing every RBG (RoleBasedGroup) field, this section follows a team from a first deployment to daily operations: single-instance deployment, multi-node instances, multiple roles, coordination, recovery, updates, maintenance, warmup, dynamic ports, scaling, and shared caching.

The story is illustrative, not a report of measured customer results. The team has an engine image, model weights, and launch arguments, and wants to deploy and maintain the service on Kubernetes.

## Different deployments, the same role model

<BestPracticeDiagram kind="overview" />

Figure: One RBG manages the Router, Prefill, and Decode roles, each of which can scale independently. Solid arrows show request routing: Router forwards client requests to Prefill and Decode, which process input and generate output, respectively.

### Single-instance deployment

The team puts the engine in an `inference` role using `standalonePattern`: each instance is one Pod, and `replicas` sets the instance count. A Pod can request one or several GPUs; one Pod does not imply one GPU. The engine still owns its launch configuration, while RBG manages the instances.

Health probes describe engine readiness, and a normal Service provides the request entry point. The team keeps the default Stateful mode for stable identities, or chooses Stateless mode when instances are interchangeable. See [single-instance deployment](./standalone.md).

### Multi-node instance deployment

A larger model no longer fits in one machine's memory. The team changes the role to `leaderWorkerPattern`, with a Leader and Workers running one instance together. This changes the Pod composition inside an instance; increasing `replicas` still adds complete inference instances.

For two machines with eight GPUs each, `size: 2` means two Pods, while tensor parallelism can be 16. `size` is not the tensor-parallel degree. The team passes the injected Leader address, member count, and member index to the engine and checks cross-node communication. See [multi-node instance deployment](./multi-node.md).

### PD disaggregated deployment

Longer inputs require separate resource planning for Prefill (processing input and producing the initial cache) and Decode (generating output tokens). In PD (Prefill-Decode) disaggregation, one RBG contains Router, Prefill, and Decode roles. Each role has its own replica count and can independently use single-Pod or Leader/Worker instances.

The Router routes requests. RBG supplies role dependencies and discovery; the engine implements KV Cache (Key/Value cache) transfer between Prefill and Decode. The team moves shared images, volumes, and resources into `roleTemplates` and patches role-specific launch arguments. See [PD disaggregated deployment](./pd-discovery.md).

## Once requests work, the first operations problems appear

After all three deployments can answer requests, the team's work is not finished. Traffic growth, member failures, and new image releases are the first three categories that appear in their incident log. The following chapters do not introduce a new generic workload; they reuse `single-engine`, `multi-engine`, and `pd-inference`, so each control can be observed on a familiar deployment. Run the exercises in a test namespace; commands use the current Kubernetes context and namespace, so check both before making changes, and stop competing autoscaling or GitOps writes while making temporary edits.

### Coordinated multi-role scaling

The first PD scale-out exposed a timing problem: Prefill received resources quickly while Decode remained queued. The new Prefill capacity could not process requests end to end; it merely held GPUs while waiting for the other role. The team created a same-name `CoordinatedPolicy` for `pd-inference`, using `scaling.maxSkew` to bound role progress and `OrderReady` to wait for the current batch to become ready. The exercise needs 16 GPUs and four RDMA allocations, with the Router unchanged; after validation, the team scales back to one instance each. See [coordinated scaling and updates](./coordination.md).

### Single-member failure, whole-instance restart

Later, a Worker in the multi-node instance was deleted. The team initially expected Kubernetes to replace only the missing Pod. In practice, the surviving Leader still held the old member's address and communication state, so the TP16 group did not recover. They configured `RecreateRoleInstanceOnPodRestart` on `multi-engine`, letting RBG recreate all members of the affected instance, with backoff and a recovery budget limiting repeated faults. The exercise retains 16 GPUs; service is interrupted while the single instance recovers. See [instance failure recovery](./recovery.md).

### In-place update and in-place scheduling

When the team released a new image, what they wanted to avoid was twofold: the Pod being replaced and rescheduled onto another node, and the model files, page cache, and compiled artifacts already prepared on the old node becoming useless. They enabled in-place updates on `single-engine`: for supported image-only changes, the Pod and node remain unchanged and the container restarts; when replacement is necessary, `Preferred` in-place scheduling encourages the new Pod to return to the previous node. This exercise needs only the original four GPUs. In-place updates do not skip pulling the new image; if the node does not already have it, it is still downloaded, and image preloading belongs to [pre-deployment warmup](./warmup.md). The team also records the boundary: in-place updates do not guarantee preservation of process-local or GPU-resident KV Cache. See [in-place updates and scheduling](./inplace-update.md).

### Service lifecycle control

Deleting a serving instance directly interrupted long requests. The team declared `lifecycle.preDelete` signal labels on the role; an independently deployed external handler removes the instance from the Router, waits for accepted requests, and then releases the deletion gate. Patio is also injected into the engine Pod through `ClusterEngineRuntimeProfile` for lifecycle cooperation and metrics. The two-instance drain exercise needs eight GPUs. See [runtime integration and lifecycle hooks](./runtime-hooks.md).

### Selective scale-down of a failed instance

When one instance or its node behaved abnormally, the default scale-down order did not necessarily choose it. The team scaled `single-engine` to three instances and used `excluded-ordinals` to retire identity 1, confirming that only the affected instance exited and released devices. Before the release exercise, they restore a dense membership. The exercise needs 12 GPUs. See [selective instance retirement](./selective-retirement.md).

### Canary release

Before a new image reaches every instance, the team uses `partition: 2` so only instance 2 updates first, compares answers, errors, and latency with instances 0 and 1, then expands one step at a time. The exercise needs 12 GPUs and retains the pre-canary snapshot. If the canary fails, they set `paused`, stop further rollout, and restore the saved image. See [canary image release](./canary-update.md) and [release pause and rollback](./rollback.md).

## As deployments multiply, the team improves runtime efficiency

Once the deployment and release process stabilized, attention shifted to startup time, port collisions, capacity following traffic, and repeated computation. These problems no longer came from a single incident; they came from everyday waste.

### Pre-deployment warmup

With model weights on remote storage, every new instance repeated the same reads, making startup time unpredictable. The team used `RoleBasedGroupWarmup` to preload images and copy weights on target nodes before deployment, with workload Pods using the same paths. Warmup moves storage reads earlier; it does not eliminate model loading or distributed communication initialization. See [pre-deployment warmup](./warmup.md).

### Dynamic ports and component discovery

After enabling hostNetwork, members placed on the same node could fail to start because they listened on the same fixed port. The team enabled the port allocator: the Leader requests a value from the configured range, Workers reference their instance's Leader value, and engine arguments consume the injected environment variable. The initialization port becomes dynamic; other fixed ports still need separate planning. See [dynamic ports and component discovery](./dynamic-port.md).

### Manual and automatic scaling

Request volume differed sharply between day and night, and manual `replicas` edits were both late and error-prone. The team enabled the ScalingAdapter for the Decode role. KEDA/HPA can adjust replicas from running requests; rbg-planner can estimate them from latency targets; the two mechanisms can be used together or separately. Missing metrics are not interpreted as zero load. See [manual and automatic scaling](./scaling.md).

### Mooncake shared KV cache

Logs showed multiple instances recomputing the same system prompts and long-document prefixes. The team deployed Mooncake Master/Store with RBG and configured SGLang HiCache to use it as the external cache backend. Master write counters do not by themselves prove cross-instance reuse, so the team validates the result with hit metrics and first-token latency on two instances. See [Mooncake shared KV cache](./mooncake.md).

These exercises also expose common boundaries. Coordination bounds progress, not cross-version protocol compatibility; in-place updates restart containers and do not guarantee preservation of process-local or GPU-resident KV Cache. The team therefore checks engine compatibility, request errors, and latency before calling a service healthy—not just Pod readiness.

## Supporting capabilities and specialized scenarios

### Runtime integration and lifecycle hooks

As the number of models grows, the team stops copying the same Pod configuration. `roleTemplates` reuse Pod configuration within one RBG. `ClusterEngineRuntimeProfile` supplies shared sidecars, init containers, volumes, and container patches across services. The two mechanisms serve different reuse scopes.

For example, a Patio sidecar coordinates engine lifecycle and exposes metrics; an optional Wrapper adapts engine launch commands. Requests still go from Router to Engine. External handlers own traffic removal and cache persistence. See [runtime integration](./runtime-hooks.md).

### Workload patterns and scheduling constraints

Use `customComponentsPattern` for differently named components within an instance, with component discovery and creation/deletion ordering. Use Gang scheduling when a distributed instance needs resources as a group, and exclusive topology or affinity when interconnect placement matters. RDMA (Remote Direct Memory Access) devices and GPU drivers are cluster dependencies; RBG does not replace device plugins or network configuration.

See [patterns](/docs/features/patterns), [Gang scheduling](/docs/features/gang-scheduling), [exclusive topology](/docs/features/exclusive-topology), and [ports and component discovery](./dynamic-port.md).

### Pre-production validation

The team tests creation, scale-out, member failure, canary rollout, rollback, and deletion, recording controller and engine latency separately. KWOK can simulate large Pod populations for orchestration tests. Real model, GPU, network, and cache performance still require real resources. See [validation and checklist](./validation.md).

The following chapters use `workloads.x-k8s.io/v1alpha2`. Images and models from upstream examples illustrate configuration, not universal engine compatibility. Check installed CRDs, controller and engine versions, and device resources before applying them. Each chapter distinguishes complete manifests from excerpts and provides validation steps and references.
