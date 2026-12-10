---
id: sglang-multi
title: SGLang 聚合多节点
---

# SGLang 聚合多节点部署

当一个 SGLang 推理实例跨多个 Kubernetes 节点时，使用 `leaderWorkerPattern`。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-multi
spec:
  roles:
    - name: inference
      replicas: 2
      leaderWorkerPattern:
        size: 4
        restartPolicyConfig:
          type: RecreateRoleInstanceOnPodRestart
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang:v0.5.9
                args:
                  - --model-path=Qwen/Qwen3-0.6B
                  - --tp-size=4
```

每个副本会变成一个 `RoleInstance`，包含 1 个 leader Pod 和 `size - 1` 个 worker Pod。

完整示例：

- [`agg-leader-worker.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/agg-leader-worker.yaml)
- [`dynamo/agg-multi-nodes.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/ecosystem/dynamo/agg-multi-nodes.yaml)
