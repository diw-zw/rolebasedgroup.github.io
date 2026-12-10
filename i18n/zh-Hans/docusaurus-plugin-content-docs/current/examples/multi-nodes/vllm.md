---
id: vllm-multi
title: vLLM 聚合多节点
---

# vLLM 聚合多节点部署

张量并行的 vLLM 请使用 `leaderWorkerPattern`，并将 `size` 设置为张量并行度。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: vllm-multi
spec:
  roles:
    - name: inference
      replicas: 1
      leaderWorkerPattern:
        size: 4
        restartPolicyConfig:
          type: RecreateRoleInstanceOnPodRestart
        template:
          spec:
            containers:
              - name: vllm
                image: vllm/vllm-openai:latest
                command:
                  - vllm
                  - serve
                args:
                  - Qwen/Qwen3-0.6B
                  - --tensor-parallel-size=4
```

RBG 会注入 leader 地址和 worker 序号，使分布式引擎无需外部注册中心即可建立进程组。
