---
id: vllm-single
title: vLLM 聚合单节点
---

# vLLM 聚合单节点部署

vLLM 与其他引擎一样，使用 v1alpha2 的 `standalonePattern`。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: vllm-single
spec:
  roles:
    - name: inference
      replicas: 1
      standalonePattern:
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
                  - --tensor-parallel-size=1
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

vLLM 集成细节请参阅 [`ecosystem-integration`](/docs/features/ecosystem-integration)。
