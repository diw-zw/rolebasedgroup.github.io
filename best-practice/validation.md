---
title: "Pre-Production Validation"
---

## Choose capabilities by scenario

Choose the managed unit, then its changes. Single-Pod and multi-Pod patterns describe instance composition; role dependencies and discovery connect services; coordination limits cross-role progress. Recovery, updates, retirement, and rollback respectively control failure scope, resource reuse, member selection, and configuration restoration.

Warmup, dynamic ports, ScalingAdapter, and shared cache solve distinct problems; enabling every feature is unnecessary. Engines own inference and cache protocols, Routers own request routing, external handlers own drain, and RBG owns orchestration. Validate their cooperation, not just Running Pods.

## Test the lifecycle with consistent requests

In an isolated namespace, record controller/CRD versions, engine image digests, model revisions, devices, network configuration, desired replicas, and policies. Multi-node tests also need actual member placement and device distribution.

| Test | Action | Acceptance evidence |
| --- | --- | --- |
| Initial deployment | Create single-Pod, multi-Pod, and PD services | Correct topology, arguments, probes, endpoints, and actual inference |
| Scale-out | Set role-specific targets | New instances become ready and Router uses them; progress follows policy |
| Member failure | Inject a Worker fault in isolation | Only the affected instance recovers; others serve; backoff and budget are observed |
| Canary | Limit update scope | Revisions match scope; answers, errors, and latency satisfy acceptance checks |
| Rollback | Pause, compare history, restore | Target revisions converge, external resources remain compatible, requests recover |
| Selective retirement | Exclude an identity while scaling down; wait before scale-up | Survivors retain identities, retired members stop receiving traffic, new identities match targets |
| Deletion | Exercise configured preDelete | Traffic removal, drain, and label release complete without stuck members |
| Warmup and cache | Compare cold, warmed, and shared-cache behavior | Verified files match placement; external hits have log/metric evidence |

Define latency/error thresholds for the application. Example values or a single successful request are not capacity guarantees. Keep fault tests controlled and preserve configuration and logs first.

## Separate controller and engine stress tests

KWOK (Kubernetes WithOut Kubelet) simulates nodes and Pod state for large-scale orchestration tests. It does not simulate GPU computation, model loading, RDMA, or request latency. Use upstream `test/stress` in a dedicated cluster with matching source.

Run this in the upstream RBG repository after preparing KWOK and the controller according to [stress testing practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/09-stress-testing-and-tuning.md). It creates, updates, and deletes test resources; never target production:

```bash
go run ./test/stress/ \
  --namespace=stress-test \
  --total-rbgs=100 \
  --roles-per-rbg=3 \
  --lws-roles=1 \
  --lws-size=4 \
  --create-qps=5 \
  --update-qps=5 \
  --delete-qps=5 \
  --in-place-update=true \
  --use-kwok-nodes=true \
  --output-dir=/tmp/rbg-stress-results \
  --timeout=30m
```

Five QPS means five submitted resource operations per second, not inference requests. Compare submission rate and actual completion throughput per phase. Inspect P50/P99 latency (50th/99th percentile), errors, API throttling, resourceVersion conflicts, and controller CPU/memory using reports, per-operation CSV, and logs.

For CPU, heap, and goroutine details, enable Go `pprof` profiling only with controlled access in the test environment. Identify bottlenecks before raising reconcile concurrency, API QPS, or resource limits; retest one variable at a time to avoid moving pressure to the API Server. Upstream measurements are not universal thresholds.

Engine stress tests require real devices, fixed input/output lengths and concurrency, and measurements of throughput, first-token latency, inter-token latency, end-to-end latency, errors, and cache hits. Include scale-out, update, and recovery periods, not only steady state.

## Production checklist

- [ ] CRDs, controller, and webhook support all used fields; upgrade/downgrade procedures are rehearsed.
- [ ] GPU/RDMA plugins, labels, topology, model storage, and permissions are available.
- [ ] Replicas and per-instance Pod/device counts are budgeted separately, with rollout/recovery headroom.
- [ ] Probes reflect engine readiness; DNS, topology files, and Router discovery work during scaling.
- [ ] Each role has one replica writer; missing scaling metrics are not interpreted as zero load.
- [ ] Recovery scope, limits, lifecycle handlers, and alerts have been tested.
- [ ] Canary/rollback checks inspect actual images and revisions; models, Profiles, and external policies have recoverable versions.
- [ ] Node-cache capacity/eviction and shared-cache isolation/fallback are defined.
- [ ] Controller logs, engine logs, metrics, and pre-release configuration are stored outside instances.

References: [stress testing and tuning](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/09-stress-testing-and-tuning.md), [monitoring](/docs/features/monitoring), [Best Practices Overview](./user-story.md).
