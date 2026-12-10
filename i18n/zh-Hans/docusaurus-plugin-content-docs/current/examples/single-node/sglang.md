---
id: sglang-single
title: SGLang 聚合单节点
---

# SGLang 聚合单节点部署

当一个 SGLang 引擎可以放入单个 Kubernetes 节点时，使用 `standalonePattern` 角色。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-single
spec:
  roles:
    - name: inference
      replicas: 1
      standalonePattern:
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang:v0.5.9
                command:
                  - python3
                  - -m
                  - sglang.launch_server
                  - --model-path
                  - Qwen/Qwen3-0.6B
                  - --host
                  - 0.0.0.0
                  - --port
                  - "8001"
                  - --tp-size
                  - "1"
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

控制器会为该角色创建一个 `RoleInstanceSet`，并为每个副本创建一个 `RoleInstance`。

完整示例：[`agg-standalone.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/agg-standalone.yaml)
