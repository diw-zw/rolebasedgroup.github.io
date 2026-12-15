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

Figure: The request Service selects Router instances. Solid arrows show the request path; the dashed arrow shows engine-managed KV Cache transfer. Each engine instance can use one Pod or a Leader/Worker group, depending on the model.

### Start with a model that fits on one machine

The team puts the engine in an `inference` role using `standalonePattern`: each instance is one Pod, and `replicas` sets the instance count. A Pod can request one or several GPUs; one Pod does not imply one GPU. The engine still owns its launch configuration, while RBG manages the instances.

Health probes describe engine readiness, and a normal Service provides the request entry point. The team keeps the default Stateful mode for stable identities, or chooses Stateless mode when instances are interchangeable. See [single-instance deployment](./standalone.md).

### Grow an instance beyond one machine

A larger model no longer fits in one machine's memory. The team changes the role to `leaderWorkerPattern`, with a Leader and Workers running one instance together. This changes the Pod composition inside an instance; increasing `replicas` still adds complete inference instances.

For two machines with eight GPUs each, `size: 2` means two Pods, while tensor parallelism can be 16. `size` is not the tensor-parallel degree. The team passes the injected Leader address, member count, and member index to the engine and checks cross-node communication. See [multi-node instance deployment](./multi-node.md).

### Separate input processing from output generation

Longer inputs require separate resource planning for Prefill (processing input and producing the initial cache) and Decode (generating output tokens). In PD (Prefill-Decode) disaggregation, one RBG contains Router, Prefill, and Decode roles. Each role has its own replica count and can independently use single-Pod or Leader/Worker instances.

The Router routes requests. RBG supplies role dependencies and discovery; the engine implements KV Cache (Key/Value cache) transfer between Prefill and Decode. The team moves shared images, volumes, and resources into `roleTemplates` and patches role-specific launch arguments. See [PD disaggregated deployment](./pd-discovery.md).

## Continue operations on the deployed examples

The operations chapters reuse the earlier manifests rather than introduce a new generic workload. Commands use the current Kubernetes context and namespace; check both before making changes. Run the exercises in a test namespace and stop competing autoscaling or GitOps writes while making temporary edits.

| Starting deployment | Exercise | Capacity during the exercise |
| --- | --- | --- |
| `pd-inference`: one Prefill + one Decode + one Router | [Scale both engines to two](./coordination.md), check readiness and Router backend refresh, then return to one each | 16 GPUs and four RDMA allocations; Router unchanged |
| `multi-engine`: one Leader + one Worker | [Delete the Worker and recover the instance](./recovery.md), compare both Pod UIDs, then repeat inference | 16 GPUs; the single instance is interrupted |
| `single-engine`: one four-GPU Pod | [Image update](./inplace-update.md), then optional [Patio injection and deletion drain](./runtime-hooks.md) | 4 GPUs for update; 8 for the two-instance drain exercise |
| The same healthy `single-engine` | [Scale to three, retire 1, add 3, canary 3](./maintenance-canary.md), then [pause and restore the saved image](./rollback.md) if validation fails | 12 GPUs; retain the pre-canary snapshot |

Keep each deployment's model, ports, storage, and GPU/TP settings. Additional replicas require enough CPU/node memory and concurrent model-volume mounts. Runtime callbacks, drain handlers, and Router refresh are stated prerequisites where needed. Each exercise ends with request checks and cleanup; write accepted changes back to the source manifest before later applies.

## Choose controls for operational problems

Once requests work, the operational questions change: how to release safely, what to do when a member fails, and how to follow traffic. Controls have different scopes: member failure affects one complete instance, rollout settings govern a role, and coordinated policies constrain multiple roles.

| Problem | RBG approach | Reading |
| --- | --- | --- |
| Prefill expands while Decode waits for resources, leaving new capacity unusable | A same-name `CoordinatedPolicy` limits creation and scale-out skew; `OrderReady` waits for the current batch | [Coordinated scaling](./coordination.md) |
| A Worker restarts while the Leader waits on its old connection | Recreate the affected instance's members with `RecreateRoleInstanceOnPodRestart`; configure backoff and a recovery budget | [Failure recovery](./recovery.md) |
| Image or Pod changes repeat expensive model preparation | Prefer in-place image updates when supported; use `Preferred` in-place scheduling when Pods must be replaced | [Updates and scheduling](./inplace-update.md) |
| Instance deletion interrupts long requests | Declare `lifecycle.preDelete` signal labels; an external handler removes traffic and drains requests before releasing the gate | [Runtime and lifecycle](./runtime-hooks.md) |
| A specific unhealthy instance must be removed | In Stateful mode, combine `excluded-ordinals` with the desired replica count and a deletion hook | [Retirement and canary](./maintenance-canary.md) |
| A release fails and must stop spreading | Use `paused` and `partition`, inspect historical configuration, then roll back | [Pause and rollback](./rollback.md) |
| Remote weight reads make startup unpredictable | Run `RoleBasedGroupWarmup` on target nodes before deployment; use the same paths in workload Pods | [Warmup](./warmup.md) |
| hostNetwork Pods on the same node collide on fixed ports | Enable the allocator; the Leader allocates and Workers reference its port | [Dynamic ports](./dynamic-port.md) |
| Manual scaling cannot follow traffic changes | Enable the role's ScalingAdapter and use HPA/KEDA; evaluate rbg-planner for latency targets | [Scaling](./scaling.md) |
| Replicas repeatedly compute the same prefix | Deploy Mooncake Master/Store with RBG and connect SGLang HiCache | [Shared KV Cache](./mooncake.md) |

Coordination bounds rollout progress, not cross-version protocol compatibility. In-place updates restart containers and do not guarantee preservation of process-local or GPU-resident KV Cache. The team checks engine compatibility, request errors, and latency as well as Pod readiness.

## Supporting capabilities and specialized scenarios

### Share operational configuration

As the number of models grows, the team stops copying the same Pod configuration. `roleTemplates` reuse Pod configuration within one RBG. `ClusterEngineRuntimeProfile` supplies shared sidecars, init containers, volumes, and container patches across services. The two mechanisms serve different reuse scopes.

For example, a Patio sidecar coordinates engine lifecycle and exposes metrics; an optional Wrapper adapts engine launch commands. Requests still go from Router to Engine. External handlers own traffic removal and cache persistence. See [runtime integration](./runtime-hooks.md).

### Express complex topology and hardware constraints

Use `customComponentsPattern` for differently named components within an instance, with component discovery and creation/deletion ordering. Use Gang scheduling when a distributed instance needs resources as a group, and exclusive topology or affinity when interconnect placement matters. RDMA (Remote Direct Memory Access) devices and GPU drivers are cluster dependencies; RBG does not replace device plugins or network configuration.

See [patterns](/docs/features/patterns), [Gang scheduling](/docs/features/gang-scheduling), [exclusive topology](/docs/features/exclusive-topology), and [ports and component discovery](./dynamic-port.md).

### Validate the lifecycle before production

The team tests creation, scale-out, member failure, canary rollout, rollback, and deletion, recording controller and engine latency separately. KWOK can simulate large Pod populations for orchestration tests. Real model, GPU, network, and cache performance still require real resources. See [validation and checklist](./validation.md).

The following chapters use `workloads.x-k8s.io/v1alpha2`. Images and models from upstream examples illustrate configuration, not universal engine compatibility. Check installed CRDs, controller and engine versions, and device resources before applying them. Each chapter distinguishes complete manifests from excerpts and provides validation steps and references.
