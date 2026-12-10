---
id: ecosystem-integration
title: 生态集成
---

RoleBasedGroup 可与多种推理生态组件集成，以支持高级部署模式。本文介绍与 NVIDIA Dynamo 和 Mooncake KV Cache 的集成。

## NVIDIA Dynamo 集成

NVIDIA Dynamo 是一个分布式推理运行时，支持 PD 分离和聚合式部署模式。RoleBasedGroup 原生支持 Dynamo SGLang 运行时。

### 核心特性

- **Kubernetes 原生服务发现**：组件发现无需外部 etcd
- **PD 分离部署**：Prefill 与 Decode 引擎分离
- **聚合式部署**：单一引擎的一体化架构
- **HPA 集成**：通过 scalingAdapter 支持动态伸缩

### Dynamo 架构

```text
┌─────────────────────────────────────────────────────────────┐
│                     RoleBasedGroup                           │
├─────────────────────────────────────────────────────────────┤
│  processor (frontend)                                        │
│  - HTTP API endpoint                                         │
│  - Request routing                                           │
│  - Load balancing                                            │
├─────────────────────────────────────────────────────────────┤
│  prefill (worker)                                            │
│  - Prompt processing                                         │
│  - KV cache production                                       │
│  - Transfer to decode                                        │
├─────────────────────────────────────────────────────────────┤
│  decode (worker)                                             │
│  - Token generation                                          │
│  - KV cache consumption                                      │
│  - Response streaming                                        │
└─────────────────────────────────────────────────────────────┘
```

### 部署示例：PD 分离部署

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: dynamo-pd-inference
spec:
  roleTemplates:
    - name: dynamo-base
      template:
        spec:
          containers:
            - name: sglang
              image: nvcr.io/nvidia/ai-dynamo/sglang-runtime:1.0.1
              env:
                - name: DYN_DISCOVERY_BACKEND
                  value: kubernetes

  roles:
    - name: processor
      replicas: 1
      standalonePattern:
        templateRef:
          name: dynamo-base
          patch:
            spec:
              containers:
                - name: sglang
                  command: ["python3", "-m", "dynamo.frontend"]

    - name: prefill
      replicas: 1
      scalingAdapter:
        enable: true
      standalonePattern:
        templateRef:
          name: dynamo-base
          patch:
            spec:
              containers:
                - name: sglang
                  command: ["python3", "-m", "dynamo.sglang"]
                  args:
                    - --disaggregation-mode=prefill
                    - --model-path=Qwen/Qwen3-0.6B

    - name: decode
      replicas: 1
      scalingAdapter:
        enable: true
      standalonePattern:
        templateRef:
          name: dynamo-base
          patch:
            spec:
              containers:
                - name: sglang
                  command: ["python3", "-m", "dynamo.sglang"]
                  args:
                    - --disaggregation-mode=decode
                    - --model-path=Qwen/Qwen3-0.6B
```

### 前置条件

1. **Dynamo 运行时镜像**：`nvcr.io/nvidia/ai-dynamo/sglang-runtime:1.0.1`
2. **GPU 节点**：具备 NVIDIA 驱动的 CUDA 节点
3. **NATS 服务**：可选，用于高级 KV 路由能力
4. **DynamoWorkerMetadata CRD**：用于 Kubernetes 原生服务发现
5. **RBAC 配置**：具备发现权限的 ServiceAccount

### Kubernetes 原生服务发现

Dynamo 支持 Kubernetes 原生服务发现，无需引入外部 etcd：

```yaml
env:
  - name: DYN_DISCOVERY_BACKEND
    value: kubernetes
  - name: POD_NAME
    valueFrom:
      fieldRef:
        fieldPath: metadata.name
  - name: POD_NAMESPACE
    valueFrom:
      fieldRef:
        fieldPath: metadata.namespace
  - name: POD_UID
    valueFrom:
      fieldRef:
        fieldPath: metadata.uid
```

Service 必须带有用于发现的具体标签：

```yaml
metadata:
  labels:
    nvidia.com/dynamo-discovery-backend: kubernetes
    nvidia.com/dynamo-discovery-enabled: "true"
    nvidia.com/dynamo-component-type: prefill
    nvidia.com/dynamo-namespace: default
```

## Mooncake KV Cache 集成

Mooncake 是一个分布式 KV Cache 系统，可在推理实例之间复用 KV Cache，从而提升吞吐并降低延迟。

### Mooncake 架构

```text
┌─────────────────────────────────────────────────────────────┐
│                   Mooncake Service                           │
├─────────────────────────────────────────────────────────────┤
│  mooncake-master                                             │
│  - Metadata server                                           │
│  - KV cache management                                       │
│  - RPC endpoint (port 50051)                                 │
│  - HTTP metadata endpoint (port 8080)                        │
├─────────────────────────────────────────────────────────────┤
│  mooncake-store                                              │
│  - Distributed storage nodes                                 │
│  - KV cache persistence                                      │
│  - Horizontal scaling                                        │
└─────────────────────────────────────────────────────────────┘
```

### 独立 Mooncake 服务

为多个推理服务部署共享的 Mooncake 集群：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: mooncake-service
spec:
  roleTemplates:
    - name: sglang-base
      template:
        spec:
          containers:
            - name: sglang
              image: lmsysorg/sglang:v0.5.5

  roles:
    - name: mooncake-master
      replicas: 1
      standalonePattern:
        templateRef:
          name: sglang-base
          patch:
            spec:
              containers:
                - name: sglang
                  command: ["mooncake_master"]
                  args:
                    - --rpc_address=$(POD_IP)
                    - --rpc_port=50051
                    - --http_metadata_server_port=8080

    - name: mooncake-store
      replicas: 3
      dependencies: ["mooncake-master"]
      standalonePattern:
        templateRef:
          name: sglang-base
          patch:
            spec:
              containers:
                - name: sglang
                  env:
                    - name: MOONCAKE_MASTER
                      value: "s-mooncake-service-mooncake-master:50051"
                  command: ["python3", "-m", "mooncake.mooncake_store_service"]
```

### 在推理 RBG 中使用 Mooncake

配置推理 Pod 使用 Mooncake 服务：

```yaml
env:
  - name: MOONCAKE_MASTER
    value: "s-mooncake-service-mooncake-master:50051"
  - name: MOONCAKE_TE_META_DATA_SERVER
    value: "http://s-mooncake-service-mooncake-master:8080/metadata"
  - name: MOONCAKE_PROTOCOL
    value: "tcp"  # RDMA 网络可设置为 "rdma"
```

在 SGLang 中启用层级缓存：

```yaml
args:
  - --enable-hierarchical-cache
  - --hicache-storage-backend=mooncake
```

### Mooncake Transfer Engine

在 vLLM 中使用 Mooncake KV Transfer 后端：

```yaml
args:
  - --kv-transfer-config
  - '{"kv_connector":"MooncakeConnector","kv_role":"kv_producer"}'  # prefill
  # 或
  - '{"kv_connector":"MooncakeConnector","kv_role":"kv_consumer"}'  # decode
```

### Mooncake 集成收益

- **KV Cache 复用**：在多个请求之间共享 KV Cache
- **降低延迟**：相似 Prompt 可获得更快响应
- **更高吞吐**：高效利用内存
- **节约成本**：降低 GPU 显存压力

## vLLM 集成

vLLM 可通过 standalonePattern 与 RoleBasedGroup 部署：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: vllm-inference
spec:
  roles:
    - name: inference
      replicas: 4
      scalingAdapter:
        enable: true
      standalonePattern:
        template:
          spec:
            containers:
              - name: vllm
                image: vllm/vllm-openai:latest
                command: ["vllm", "serve"]
                args:
                  - Qwen/Qwen3-0.6B
                  - --tensor-parallel-size=1
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

## SGLang 集成

SGLang 可独立部署，也可配合张量并行部署：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-tp-inference
spec:
  roles:
    - name: inference
      replicas: 2
      leaderWorkerPattern:
        size: 4  # TP=4
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang:latest
                args:
                  - --model-path=Qwen/Qwen3-0.6B
                  - --tp-size=4
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

## 示例

### Dynamo 示例

- [Dynamo 聚合式部署](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/agg.yaml)
- [Dynamo PD 分离部署](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/pd-disagg.yaml)
- [Dynamo 多节点部署](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/agg-multi-nodes.yaml)
- [Dynamo 基础设施](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/)（etcd、nats）

### Mooncake 示例

- [独立 Mooncake 服务](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/mooncake/mooncake-store/standalone-mooncake-store.yaml)
- [vLLM 搭配 Mooncake Transfer Engine](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/mooncake/mooncake-transfer-engine/vllm-pd-disagg-with-mooncake-te.yaml)
- [SGLang 搭配 Mooncake Transfer Engine](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/mooncake/mooncake-transfer-engine/sgl-pd-disagg-with-mooncake-te.yaml)
- [Mooncake KV Cache 复用](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/mooncake/mooncake-store/)

### 基础设施示例

- [ETCD 部署](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/etcd.yaml)
- [NATS 部署](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/nats.yaml)
