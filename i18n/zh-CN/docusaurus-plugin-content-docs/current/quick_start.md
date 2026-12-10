---
id: quick_start
title: 快速开始
---

RoleBasedGroup (RBG) 是一个自定义资源，用于描述一组角色、每个角色使用的 Pod 形态，以及这些角色之间的关系。它管理需要协同调度、生命周期管理、滚动更新和可选 Gang 调度的多角色推理工作负载。

## 部署一个最小 RoleBasedGroup

安装 RBG 后，先创建一个单角色服务，每个实例对应一个 Pod：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: quickstart
spec:
  roles:
    - name: inference
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: inference
                image: example/inference:latest
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

```bash
kubectl apply -f quickstart.yaml
kubectl get rolebasedgroup quickstart
```

## 概念视图

![rbg](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/rbg.jpg)

## 核心功能

- [多角色](/docs/features/multiroles)
- [工作负载形态](/docs/features/patterns)
- [角色依赖](/docs/features/role-dependencies)
- [自动伸缩](/docs/features/autoscaler)
- [更新策略](/docs/features/update-strategy)
- [协同策略](/docs/features/coordinated-policy)
- [故障处理](/docs/features/failure-handling)
- [Gang 调度](/docs/features/gang-scheduling)
- [独占拓扑](/docs/features/exclusive-topology)
- [监控](/docs/features/monitoring)

## PD 同节点部署（Colocation）

当请求进入 LLM 推理引擎时，系统会先用用户输入生成第一个 token（**Prefill**），再以自回归方式逐 token 生成输出（**Decode**）。一个请求通常包含一次 Prefill 和多次 Decode，直到终止。

![colocation](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/colocation.png)

### 聚合部署（单节点）

当模型足够小、单个 Kubernetes 节点即可加载全部模型文件时，可以使用聚合部署，将 LLM 推理服务部署在单节点上。

![single-node](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/single-node.jpg)

#### 聚合推理示例

- [聚合 Standalone](https://github.com/sgl-project/rbg/tree/main/examples/inference/agg-standalone.yaml)
- [聚合 Leader-Worker](https://github.com/sgl-project/rbg/tree/main/examples/inference/agg-leader-worker.yaml)

### 聚合部署（多节点张量并行）

当模型过大、单节点无法加载全部文件时，可以使用带张量并行的多节点分布式推理。

![multi-nodes](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/multi-nodes.jpg)

#### 多节点聚合示例

- [聚合多节点（Dynamo）](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/agg-multi-nodes.yaml)

## PD 分离部署

将 Prefill 和 Decode 两个阶段放在同一组实例中，并在所有用户和请求间统一批处理，不仅会造成明显的 Prefill/Decode 干扰，还会耦合两个阶段的资源分配与并行策略。将 Prefill 与 Decode 计算分离，可以显著提升 LLM 服务的性能。

![pd-disagg](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/pd-disagg.jpg)

### PD 分离推理示例

使用 RBG 部署 PD 分离推理服务。

![rbg-pd](https://raw.githubusercontent.com/sgl-project/rbg/main/doc/img/rbg-pd.jpg)

- [PD 分离 Standalone](https://github.com/sgl-project/rbg/tree/main/examples/inference/pd-disagg-standalone.yaml)
- [PD 分离 Leader-Worker](https://github.com/sgl-project/rbg/tree/main/examples/inference/pd-disagg-leader-worker.yaml)
- [PD 分离多节点（Dynamo）](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/pd-disagg-multi-nodes.yaml)

## 生态集成

如需使用 NVIDIA Dynamo 或 Mooncake KV Cache 的高级部署：

- [Dynamo 集成](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/dynamo/)
- [Mooncake 集成](https://github.com/sgl-project/rbg/tree/main/examples/inference/ecosystem/mooncake/)

详细文档见[生态集成](/docs/features/ecosystem-integration)。
