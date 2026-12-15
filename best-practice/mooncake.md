---
title: "Mooncake Shared KV Cache"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

Many requests repeat the same system prompt or process the same long document. Each instance normally recomputes those prefixes, even though another instance already produced the same KV Cache (Key/Value cache). Shared cache moves that result into a service other instances can read.

Mooncake Store provides such a distributed storage pool: Master manages metadata, and Store instances contribute memory. RBG organizes them as roles, with dependencies and replica counts. This chapter uses Mooncake Store as the external storage backend for SGLang HiCache (Hierarchical Cache), not the PD Transfer Engine configuration.

Cache services need no GPUs; engines still need model-appropriate devices. Before deploying, verify that the selected SGLang image contains compatible Mooncake binaries and Python modules.

## Deploy Master and Store

<BestPracticeDiagram kind="mooncake" />

Figure: dotted arrows show registration and metadata operations; solid bidirectional arrows show cache data reads and writes. Master locates objects; cache data is exchanged with the Store pool. Each Store contributes a 10 GB segment in this example, giving about 30 GB raw capacity. Usable capacity and cross-instance hits depend on backend policies and engine compatibility.

This complete RBG example adapts the upstream configuration to use TCP with HTTP metadata consistently, which makes initial connectivity checks easier to reason about. A 10 GB segment with 16 GiB memory per Store is illustrative; allow for process, buffer, and protocol overhead beyond the segment itself:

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

Use short Service names within a namespace and namespace-qualified names across namespaces. Dependencies delay initial Store creation until the Master is ready. They do not implement Master high availability or cache replication. Also, TCP probes only prove that a process is listening, so verify Store registration separately.

## Connect the engine through HiCache

The engine must opt into the external cache explicitly. Place this engine-container excerpt into a two-replica standalone role, and supply resources, shared memory, and probes:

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

The commonest configuration mistakes are mismatches. Master RPC and metadata settings must be identical on Stores and engines. HTTP metadata and `P2PHANDSHAKE` are different exchange modes; do not mix them casually. Model revision, tokenizer, cache layout, and key conventions must also be compatible. Tenant isolation and data access policies belong to backend and application design, not to RBG.

RDMA (Remote Direct Memory Access) requires suitable NICs, device plugins, names, and resource requests on both Stores and engines. Grant only required memory-lock permissions; do not default to privileged containers.

## Validate reuse across instances

```bash
kubectl apply -f mooncake-service.yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=mooncake-service -o wide
kubectl logs mooncake-service-mooncake-master-0 -c mooncake --tail=100
kubectl logs mooncake-service-mooncake-store-0 -c mooncake --tail=100
```

Match the Master's registered nodes and reported capacity against the Stores that actually succeeded. Three 10 GB segments provide about 30 GB raw capacity; replication, reservation, and metadata reduce the capacity usable for objects.

Name the engine RBG `cache-engine`, then forward each instance in a separate terminal:

```bash
kubectl port-forward pod/cache-engine-inference-0 8001:8000
```

```bash
kubectl port-forward pod/cache-engine-inference-1 8002:8000
```

Send a fixed long prefix to instance 0, wait for external writes, then send the identical token prefix to instance 1, which has not yet processed it. Record engine logs, external-cache hit metrics, and first-token latency, and compare them with an external-cache-disabled baseline.

Be careful about what the numbers prove. Nonzero Master `Storage` or `Keys` indicates writes, not reuse by instance 1; keys not doubling is also insufficient evidence. Reuse depends on the engine's write, eviction, and prefetch policies. Finally, assume memory contents can disappear: a Store restart or scale-down can lose them, and in-place updates restart engine processes. Test fallback behavior and acceptable latency separately.

References: [Mooncake Store practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/10-deploy-mooncake-store-with-rbg.md), [ecosystem integration](/docs/features/ecosystem-integration), [single-instance deployment](./standalone.md).
