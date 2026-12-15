---
title: "PD Disaggregated Deployment"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Introduction

The single-role example treats one engine as one instance. That is convenient for a first deployment, but long prompts and long generations place different pressure on the engine. Prefill processes the input and prepares the KV Cache (Key/Value cache); Decode uses that cache to generate output tokens. PD (Prefill/Decode) disaggregation splits those responsibilities into separate roles so each can be scaled and resourced independently.

The result is no longer a single engine talking to clients directly. A Router receives client requests, forwards the prefill part to Prefill, and then routes generation to Decode. Prefill and Decode also transfer KV Cache between them over Mooncake using RDMA (Remote Direct Memory Access). This chapter therefore describes not only "what each role runs", but also "how the components find each other and in what order they start".

The example serves DeepSeek V4.1 Flash with:

- Prefill: one instance, one Pod, four GPUs, TP4;
- Decode: one instance, one Pod, four GPUs, TP4;
- Router: one CPU-only Pod;
- 8 GPUs in total, because the engines form two independent TP4 groups.

Both engines listen on HTTP port 8999. Prefill additionally exposes bootstrap port 8998 for KV Cache transfer initialization, while the Router listens for clients on port 8000.

## Prerequisites

This deployment has more external dependencies than the single-role example, so check them before applying the manifest:

- Install the NVIDIA GPU and RDMA device plugins.
- Create a PersistentVolumeClaim (PVC) named `model-demo-fluid` in the workload namespace. Both engines must read the same weights at `/mnt/readonly/deepseek-ai-deepseek-v4.1-flash/main` after mounting. If the engines are placed on separate nodes, the storage must support concurrent read-only access from both nodes.
- Choose a GPU SGLang image supporting DeepSeek V4.1 Flash, PD disaggregation, Mooncake, and the flags shown below.
- Confirm GPU memory, CPU, node memory, and network capacity for the combined deployment.

`SGLANG_GPU_IMAGE` is a placeholder. Replace both `RDMA_DEVICE_LIST` values with the comma-separated RDMA device names visible inside the engine Pods. The manifest requests `rdma/hca: "1"` for each engine; use the resource name your device plugin advertises. Finally, because `--trust-remote-code` allows model-provided code to execute, use only trusted weights and model code.

<BestPracticeDiagram kind="pd" />

Figure: Prefill and Decode each contain one Pod with four GPUs and TP4. Solid arrows show requests through Router; the dashed arrow shows Mooncake/RDMA KV Cache transfer between the engines. The card labels match the HTTP, bootstrap, and Router ports below.

The complete manifest uses `pd-inference` as the RBG and request Service name. Replace the image, RDMA device list, and PVC name as required, then save it as `pd-inference.yaml`.

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: pd-inference
spec:
  roleTemplates:
    - name: pd-engine
      template:
        spec:
          containers:
            - name: engine
              image: SGLANG_GPU_IMAGE
              command: [python3, -m, sglang.launch_server]
              ports:
                - {name: http, containerPort: 8999}
              env:
                - name: POD_IP
                  valueFrom:
                    fieldRef:
                      fieldPath: status.podIP
              resources:
                requests: {nvidia.com/gpu: "4", rdma/hca: "1"}
                limits: {nvidia.com/gpu: "4", rdma/hca: "1"}
              startupProbe:
                httpGet: {path: /health, port: http}
                periodSeconds: 10
                failureThreshold: 180
              readinessProbe:
                httpGet: {path: /health, port: http}
                periodSeconds: 10
                timeoutSeconds: 5
              volumeMounts:
                - name: models
                  mountPath: /mnt/readonly
                  readOnly: true
                - name: dshm
                  mountPath: /dev/shm
          volumes:
            - name: models
              persistentVolumeClaim:
                claimName: model-demo-fluid
            - name: dshm
              emptyDir:
                medium: Memory
                sizeLimit: 64Gi
  roles:
    - name: prefill
      replicas: 1
      servicePorts:
        - {name: http, port: 8999, targetPort: 8999}
        - {name: bootstrap, port: 8998, targetPort: 8998}
      standalonePattern:
        templateRef:
          name: pd-engine
          patch:
            spec:
              containers:
                - name: engine
                  ports:
                    - {name: http, containerPort: 8999}
                    - {name: bootstrap, containerPort: 8998}
                  args:
                    - --model-path=/mnt/readonly/deepseek-ai-deepseek-v4.1-flash/main
                    - --served-model-name=deepseek-v4.1-flash
                    - --host=0.0.0.0
                    - --port=8999
                    - --tp-size=4
                    - --trust-remote-code
                    - --enable-metrics
                    - --enable-cache-report
                    - --disaggregation-mode=prefill
                    - --disaggregation-transfer-backend=mooncake
                    - --disaggregation-ib-device=RDMA_DEVICE_LIST
    - name: decode
      replicas: 1
      servicePorts:
        - {name: http, port: 8999, targetPort: 8999}
      standalonePattern:
        templateRef:
          name: pd-engine
          patch:
            spec:
              containers:
                - name: engine
                  args:
                    - --model-path=/mnt/readonly/deepseek-ai-deepseek-v4.1-flash/main
                    - --served-model-name=deepseek-v4.1-flash
                    - --host=0.0.0.0
                    - --port=8999
                    - --tp-size=4
                    - --trust-remote-code
                    - --enable-metrics
                    - --enable-cache-report
                    - --disaggregation-mode=decode
                    - --disaggregation-transfer-backend=mooncake
                    - --disaggregation-ib-device=RDMA_DEVICE_LIST
    - name: router
      replicas: 1
      dependencies: [prefill, decode]
      servicePorts:
        - {name: http, port: 8000, targetPort: 8000}
      standalonePattern:
        template:
          spec:
            containers:
              - name: router
                image: registry-cn-hangzhou.ack.aliyuncs.com/dev/sglang-router:v0.2.4
                command: [python3, -m, sglang_router.launch_router]
                args:
                  - --pd-disaggregation
                  - --prefill
                  - http://s-pd-inference-prefill:8999
                  - "8998"
                  - --decode
                  - http://s-pd-inference-decode:8999
                  - --policy
                  - cache_aware
                  - --host
                  - 0.0.0.0
                  - --port
                  - "8000"
                ports:
                  - {name: http, containerPort: 8000}
                resources:
                  requests: {cpu: "8", memory: 16Gi}
                  limits: {cpu: "16", memory: 32Gi}
                readinessProbe:
                  httpGet: {path: /health, port: http}
                  periodSeconds: 10
                  timeoutSeconds: 5
                  failureThreshold: 60
---
apiVersion: v1
kind: Service
metadata:
  name: pd-inference
spec:
  type: ClusterIP
  selector:
    rbg.workloads.x-k8s.io/group-name: pd-inference
    rbg.workloads.x-k8s.io/role-name: router
  ports:
    - {name: http, port: 8000, targetPort: http}
```

Two settings deserve attention before the first apply. The engines use SGLang's default bootstrap port 8998; if your image changes it, update Prefill's engine configuration, container port, `servicePorts`, and the Router's bootstrap argument together, or the components will disagree about where to initialize KV Cache transfer. Each engine also receives a 64Gi memory-backed `/dev/shm` volume and an approximately 30-minute startup-probe window. Treat both as example budgets and adjust them from measured memory use and startup time.

## Initial creation order

Router role excerpt, with the Pod template omitted:

```yaml
name: router
replicas: 1
dependencies: [prefill, decode]
```

The excerpt above means the Router is not created until Prefill and Decode are ready. This matters on the first deployment because a Router that starts before its backends may reject or fail health checks while the engines are still loading a model.

Dependencies are only an initial creation order. They will not restart an existing Router and will not refresh its backend list after scaling. Some engines reverse the registration direction and require Workers to register themselves with the Router; in that case, choose the dependency direction that matches the engine protocol, and avoid cycles.

## Discovery and request entry point

RBG creates a `s-<rbg-name>-<role-name>` Headless Service for each role. This example has one instance per engine role, so the Router can use stable role addresses: `http://s-pd-inference-prefill:8999`, followed by bootstrap port `8998`, and `http://s-pd-inference-decode:8999`. The number after the Prefill URL is the bootstrap port, not an instance count.

A Stateful single-Pod instance also has its own address, such as `pd-inference-prefill-0.s-pd-inference-prefill`. Add the namespace and cluster domain when accessing it from another namespace. A multi-Pod Leader address contains a component index as well, such as `pd-inference-prefill-0-0.s-pd-inference-prefill`.

How the Router should discover backends depends on how its population changes:

- Small fixed populations: explicitly configure member addresses as in the engine example.
- Scaling populations: use supported dynamic discovery, registration, or topology-file reload. Multiple DNS answers alone do not guarantee continuous Router refresh.
- Stateful native roles: read `/etc/rbg/config.yaml`; role `servicePorts` supply its ports. Consumers must reread updated files.

One failure mode is worth internalizing early: Headless Services can publish addresses for members that are not ready yet. DNS resolving successfully therefore does not prove that the engine can serve or transfer KV Cache. Keep the normal client Service selecting only the Router, so clients do not bypass the component that owns request routing.

## Reusing configuration with RoleTemplate

Prefill and Decode differ mainly in their launch arguments, while their image, resources, probes, and volumes are the same. Writing both Pod templates in full would make every future edit happen twice. The manifest instead defines a shared `pd-engine` RoleTemplate and lets both roles reference it through `standalonePattern.templateRef.name`. Each patch supplies the full argument list with its own `--disaggregation-mode`; Prefill additionally adds the bootstrap container port. Router uses a separate Pod template because it does not need the engine's GPU requests.

The patch behavior is the main source of mistakes. `template` and `templateRef` are mutually exclusive. Strategic Merge Patch merges containers by `name` and merges maps recursively, but it replaces `args` and `command` lists entirely rather than appending to them. That is why each role supplies a complete argument list. For Leader/Worker roles, RBG applies the base template, then `templateRef.patch`, then `leaderTemplatePatch` or `workerTemplatePatch`.

## Validation and troubleshooting

In a test namespace with the prerequisites prepared, apply the manifest and inspect all three roles:

```bash
kubectl apply -f pd-inference.yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -o wide
kubectl get svc s-pd-inference-prefill s-pd-inference-decode
kubectl get configmap pd-inference -o yaml
kubectl get pod pd-inference-prefill-0 -o yaml
kubectl get pod pd-inference-decode-0 -o yaml
kubectl logs pd-inference-prefill-0 -c engine --tail=100
kubectl logs pd-inference-decode-0 -c engine --tail=100
kubectl logs pd-inference-router-0 -c router --tail=100
kubectl port-forward service/pd-inference 8000:8000
```

Keep `port-forward` running, open another terminal, and send a request through the Router using the model name configured on the engines:

```bash
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":64}'
```

Check the deployment at three levels:

1. Resources: Prefill and Decode each have one Pod with four GPUs and the RDMA resource, initialize TP4, and can read the same weights.
2. Ports: Router uses Prefill HTTP 8999 plus bootstrap 8998, Decode HTTP 8999, and client port 8000.
3. Runtime: engine logs confirm successful Mooncake transfer. DNS resolution alone does not establish that.

After scaling, send requests and confirm new instances actually receive traffic. A larger desired replica count in RBG is not, by itself, evidence that the Router knows about the new backends.

Finally, test recovery before relying on it. In the Mooncake setup used by this example, a Decode restart requires restarting Prefill to clear stale mappings. Cross-role recovery must be planned and verified for the engine version you deploy; RBG's initial dependencies and instance-local recovery do not perform that coordination automatically.

References: [deployment practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/01-deploy-inference-service.md), [RoleTemplate practice](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/en/02-using-role-templates.md), [role dependencies](/docs/features/role-dependencies).
