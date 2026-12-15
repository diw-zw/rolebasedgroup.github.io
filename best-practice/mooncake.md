---
title: "Mooncake Shared KV Cache"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Operate shared cache as a service

Instances processing identical system prompts or long documents can reuse shared KV Cache (Key/Value cache) instead of recomputing prefixes. Mooncake Store provides a distributed storage pool: Master manages metadata and Store contributes memory. RBG organizes these as roles with dependencies and replica counts.

This chapter uses Mooncake Store as the external storage backend for SGLang HiCache (Hierarchical Cache), not the PD Transfer Engine configuration. Cache services need no GPUs; engines still need model-appropriate devices. Verify that the selected SGLang image contains compatible Mooncake binaries and Python modules.

## Deploy Master and Store

<BestPracticeDiagram kind="mooncake" />

Figure: dotted arrows show registration and metadata operations; solid bidirectional arrows show cache data reads and writes. Master locates objects; cache data is exchanged with the Store pool. Each Store contributes a 10 GB segment in this example, giving about 30 GB raw capacity. Usable capacity and cross-instance hits depend on backend policies and engine compatibility.

This complete RBG example adapts the upstream configuration to use TCP with HTTP metadata consistently for initial connectivity checks. A 10 GB segment with 16 GiB memory per Store is illustrative; allow for process, buffer, and protocol overhead:

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: mooncake-service
spec:
  roles:
    - name: mooncake-master
      replicas: 1
      servicePorts:
        - {name: rpc, port: 50051}
        - {name: metadata, port: 8080}
      standalonePattern:
        template:
          spec:
            containers:
              - name: mooncake
                image: lmsysorg/sglang:v0.5.9
                command: [mooncake_master]
                args:
                  - --rpc_address
                  - $(POD_IP)
                  - --rpc_port
                  - "50051"
                  - --http_metadata_server_host
                  - $(POD_IP)
                  - --http_metadata_server_port
                  - "8080"
                  - --enable_http_metadata_server
                  - --metrics_port
                  - "9003"
                env:
                  - name: POD_IP
                    valueFrom:
                      fieldRef: {fieldPath: status.podIP}
                ports:
                  - {name: rpc, containerPort: 50051}
                  - {name: metadata, containerPort: 8080}
                readinessProbe:
                  tcpSocket: {port: 8080}
                  periodSeconds: 10
                resources:
                  requests: {cpu: "1", memory: "1Gi"}
                  limits: {memory: "2Gi"}
    - name: mooncake-store
      replicas: 3
      dependencies: [mooncake-master]
      standalonePattern:
        template:
          spec:
            containers:
              - name: mooncake
                image: lmsysorg/sglang:v0.5.9
                command: [python3, -m, mooncake.mooncake_store_service]
                args: [--port, "8088"]
                env:
                  - name: POD_IP
                    valueFrom:
                      fieldRef: {fieldPath: status.podIP}
                  - {name: MOONCAKE_MASTER, value: "s-mooncake-service-mooncake-master:50051"}
                  - {name: MOONCAKE_TE_META_DATA_SERVER, value: "http://s-mooncake-service-mooncake-master:8080/metadata"}
                  - {name: MOONCAKE_GLOBAL_SEGMENT_SIZE, value: "10gb"}
                  - {name: MOONCAKE_LOCAL_BUFFER_SIZE, value: "0"}
                  - {name: MOONCAKE_PROTOCOL, value: tcp}
                  - {name: MOONCAKE_LOCAL_HOSTNAME, value: "$(POD_IP)"}
                ports:
                  - {name: http, containerPort: 8088}
                readinessProbe:
                  tcpSocket: {port: 8088}
                  periodSeconds: 10
                resources:
                  requests: {cpu: "2", memory: "16Gi"}
                  limits: {memory: "16Gi"}
```

Use short Service names within a namespace and namespace-qualified names across namespaces. Dependencies delay initial Store creation until Master readiness; they implement neither Master high availability nor cache replication. TCP probes check listening ports, so verify registration separately.

## Connect the engine through HiCache

Place this engine-container excerpt into a two-replica standalone role. Supply resources, shared memory, and probes:

```yaml
name: engine
image: lmsysorg/sglang:v0.5.9
command: [python3, -m, sglang.launch_server]
args:
  - --model-path
  - Qwen/Qwen3-0.6B
  - --host
  - 0.0.0.0
  - --port
  - "8000"
  - --enable-hierarchical-cache
  - --hicache-storage-backend
  - mooncake
env:
  - {name: MOONCAKE_MASTER, value: "s-mooncake-service-mooncake-master:50051"}
  - {name: MOONCAKE_TE_META_DATA_SERVER, value: "http://s-mooncake-service-mooncake-master:8080/metadata"}
  - {name: MOONCAKE_GLOBAL_SEGMENT_SIZE, value: "0"}
  - {name: MOONCAKE_LOCAL_BUFFER_SIZE, value: "16777216"}
  - {name: MOONCAKE_PROTOCOL, value: tcp}
```

Master RPC and metadata settings must match on Stores and engines. HTTP metadata and `P2PHANDSHAKE` are different exchange modes; do not mix them casually. Model revision, tokenizer, cache layout, and key conventions must be compatible. Tenant isolation and data access policies belong to backend and application design.

RDMA (Remote Direct Memory Access) requires suitable NICs, device plugins, names, and resource requests on both Stores and engines. Grant only required memory-lock permissions; do not default to privileged containers.

## Validate reuse across instances

```bash
kubectl apply -f mooncake-service.yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=mooncake-service -o wide
kubectl logs mooncake-service-mooncake-master-0 -c mooncake --tail=100
kubectl logs mooncake-service-mooncake-store-0 -c mooncake --tail=100
```

Match registered nodes and reported capacity to successful Stores. Three 10 GB segments provide about 30 GB raw capacity; replication, reservation, and metadata reduce usable object capacity.

Name the engine RBG `cache-engine`, then forward each instance in a separate terminal:

```bash
kubectl port-forward pod/cache-engine-inference-0 8001:8000
```

```bash
kubectl port-forward pod/cache-engine-inference-1 8002:8000
```

Send a fixed long prefix to instance 0, wait for external writes, then send the identical token prefix to instance 1, which has not processed it. Record engine logs, external-cache hit metrics, and first-token latency; compare with an external-cache-disabled baseline.

Nonzero Master `Storage` or `Keys` indicates writes, not proof of reuse by instance 1. Keys not doubling is insufficient evidence too. Reuse depends on engine write, eviction, and prefetch policies. Store restart or scale-down can lose memory contents, and in-place updates restart processes. Test fallback and acceptable latency separately.

References: [Mooncake Store practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/10-deploy-mooncake-store-with-rbg.md), [ecosystem integration](/docs/features/ecosystem-integration), [single-role deployment](./standalone.md).
