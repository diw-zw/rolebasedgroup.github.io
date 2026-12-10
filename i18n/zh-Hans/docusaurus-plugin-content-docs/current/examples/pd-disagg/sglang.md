---
id: sglang-pd
title: SGLang PD 分离部署
---

# SGLang Prefill/Decode 分离部署

将模型的 prefill 和 decode 建模为独立角色；如需协同更新或协同伸缩，再使用 `CoordinatedPolicy`。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: sglang-pd
spec:
  roles:
    - name: prefill
      replicas: 2
      standalonePattern:
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang:v0.5.9
                args:
                  - --disaggregation-mode=prefill
    - name: decode
      replicas: 4
      leaderWorkerPattern:
        size: 2
        template:
          spec:
            containers:
              - name: sglang
                image: lmsysorg/sglang:v0.5.9
                args:
                  - --disaggregation-mode=decode
```

完整示例：

- [`pd-disagg-standalone.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/pd-disagg-standalone.yaml)
- [`pd-disagg-leader-worker.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/pd-disagg-leader-worker.yaml)
- [`sgl-pd-disagg-with-mooncake-te.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/ecosystem/mooncake/mooncake-transfer-engine/sgl-pd-disagg-with-mooncake-te.yaml)
