---
id: vllm-pd
title: vLLM PD 分离部署
---

# vLLM Prefill/Decode 分离部署

生产环境的 vLLM PD 分离部署，请参考 Mooncake 传输引擎示例。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: vllm-pd
spec:
  roleTemplates:
    - name: vllm-base
      template:
        spec:
          containers:
            - name: vllm
              image: vllm/vllm-openai:latest
  roles:
    - name: prefill
      replicas: 1
      standalonePattern:
        templateRef:
          name: vllm-base
          patch:
            spec:
              containers:
                - name: vllm
                  args:
                    - --kv-transfer-config
                    - '{"kv_connector":"MooncakeConnector","kv_role":"kv_producer"}'
    - name: decode
      replicas: 1
      standalonePattern:
        templateRef:
          name: vllm-base
          patch:
            spec:
              containers:
                - name: vllm
                  args:
                    - --kv-transfer-config
                    - '{"kv_connector":"MooncakeConnector","kv_role":"kv_consumer"}'
```

完整示例：[`vllm-pd-disagg-with-mooncake-te.yaml`](https://github.com/sgl-project/rbg/blob/main/examples/inference/ecosystem/mooncake/mooncake-transfer-engine/vllm-pd-disagg-with-mooncake-te.yaml)
