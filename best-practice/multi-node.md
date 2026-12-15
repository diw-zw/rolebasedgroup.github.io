---
title: "Multi-Node Instance Deployment"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## Scaling replicas versus growing an instance

At some point a model no longer fits in one machine's memory. When that happens, adding `replicas` does not help: each replica would still be a single-Pod engine that is too large for one node. What needs to grow is the instance itself, so its compute spans multiple Pods.

That is what `leaderWorkerPattern` expresses. Inside one instance, RBG creates a Leader Pod plus Worker Pods, and the engine treats them as one distributed execution group. Two fields now describe different dimensions:

- `replicas` still counts complete instances.
- `leaderWorkerPattern.size` counts Pods inside one instance, including the Leader.

This example sets `replicas: 1` and `size: 2`, so you get one instance made of one Leader Pod and one Worker Pod. Each Pod uses eight GPUs, so the instance needs 16 GPUs. If you instead increase `replicas` to 2, Kubernetes duplicates the whole two-Pod engine and needs 32 GPUs.

Save the complete RBG below as `multi-engine.yaml`. It places the two members on two eight-GPU nodes, requests `nvidia.com/gpu` resources, and runs with `--tp-size=16`. Keep the deployment after validation: the [recovery exercise](./recovery.md) reuses it.

<BestPracticeDiagram kind="multinode" />

Figure: Instance 0 contains two Pods on two eight-GPU nodes, with 16 GPUs participating in tensor parallelism. The Service selects only the Leader. Use affinity or topology settings to enforce placement on separate nodes.

Before applying, prepare the inputs the engine expects:

- The example model directory is `/mnt/local/qwen3.8-2.4t-a95b`. Both nodes need identical, readable weights that the engine can load.
- Replace `SGLANG_GPU_IMAGE` with a SGLang image that supports the model, its weight precision, and your GPU hardware. A 16-GPU topology alone does not prove model compatibility, so verify the combination before the first deployment.
- Confirm GPU memory covers both weights and runtime allocations.
- Allow communication between the Pods on initialization port 29500 and the engine's other communication ports.

The example also gives each Pod a 64Gi memory-backed shared-memory volume and adds health probes to the Leader. Treat these as starting budgets: adjust them from measured startup time and memory use, not from this document.

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: multi-engine
spec:
  roles:
    - name: inference
      replicas: 1
      servicePorts:
        - {name: http, port: 8000, targetPort: 8000}
      leaderWorkerPattern:
        size: 2
        sharedServiceSelection: LeaderOnly
        restartPolicyConfig:
          type: RecreateRoleInstanceOnPodRestart
        template:
          spec:
            affinity:
              podAntiAffinity:
                requiredDuringSchedulingIgnoredDuringExecution:
                  - labelSelector:
                      matchLabels:
                        rbg.workloads.x-k8s.io/group-name: multi-engine
                        rbg.workloads.x-k8s.io/role-name: inference
                    topologyKey: kubernetes.io/hostname
            containers:
              - name: engine
                image: SGLANG_GPU_IMAGE
                command: [sh, -c]
                args:
                  - |
                    set -e
                    exec python3 -m sglang.launch_server \
                      --model-path /mnt/local/qwen3.8-2.4t-a95b \
                      --served-model-name=qwen3.8-2.4t-a95b \
                      --host 0.0.0.0 \
                      --port 8000 \
                      --tp-size=16 \
                      --dist-init-addr="${RBG_LWP_LEADER_ADDRESS}:29500" \
                      --nnodes="${RBG_LWP_GROUP_SIZE}" \
                      --node-rank="${RBG_LWP_WORKER_INDEX}"
                ports:
                  - {name: http, containerPort: 8000}
                resources:
                  requests: {nvidia.com/gpu: "8"}
                  limits: {nvidia.com/gpu: "8"}
                volumeMounts:
                  - name: model-weights
                    mountPath: /mnt/local
                    readOnly: true
                  - name: dshm
                    mountPath: /dev/shm
            volumes:
              - name: model-weights
                hostPath:
                  path: /mnt/local
                  type: Directory
              - name: dshm
                emptyDir: {medium: Memory, sizeLimit: 64Gi}
        leaderTemplatePatch:
          spec:
            containers:
              - name: engine
                startupProbe:
                  httpGet: {path: /health, port: http}
                  periodSeconds: 10
                  failureThreshold: 180
                readinessProbe:
                  httpGet: {path: /health, port: http}
                  periodSeconds: 10
```

## Member identity and launch arguments

| Injected variable | Value and purpose |
| --- | --- |
| `RBG_LWP_GROUP_SIZE` | `2` on both Pods, passed to `--nnodes` |
| `RBG_LWP_WORKER_INDEX` | `0` for Leader, `1` for Worker, passed to `--node-rank` |
| `RBG_LWP_LEADER_ADDRESS` | The instance's Leader address; append the initialization port in `--dist-init-addr` |

Both members intentionally use the same `sh -c` script. RBG injects the variables in the table above, and the shell expands `${RBG_LWP_GROUP_SIZE}`, `${RBG_LWP_WORKER_INDEX}`, and `${RBG_LWP_LEADER_ADDRESS}` at startup. The same manifest therefore produces a Leader and a Worker without two separate Pod templates. Kubernetes also supports `$(VAR)` expansion in direct `command` and `args`; this example chooses shell expansion because the script concatenates the Leader address and port.

When checking the engine arguments, keep the two scales separate: `--tp-size=16` corresponds to all 16 GPUs in the instance, while `--nnodes=2` corresponds to its two Pod members. If you use hybrid tensor/pipeline or another parallelism scheme, follow the engine's own rules for mapping arguments to members.

One caveat is easy to miss: requesting eight GPUs per Pod does not place the Pods on different machines. If two members land on one node, the instance cannot use the resources you planned for it. Express placement explicitly through the anti-affinity shown in the manifest, or through topology settings when interconnect placement matters.

## Requests and scheduling

Only the Leader answers client requests, even though Workers do a full share of the computation. `LeaderOnly` makes the shared role Service select Leaders only, and the request Service should follow the same rule. With the native RoleInstanceSet backend, Workers do not receive shared-service DNS identities by default, so do not assume that every address listed in the discovery ConfigMap resolves as a service endpoint. Changing `sharedServiceSelection` to `All` changes both service selection and Pod DNS settings and can trigger replacement, so treat it as a deliberate change.

Two other scheduling choices depend on your cluster. If the instance should receive all of its resources at once, use [Gang scheduling](/docs/features/gang-scheduling). If members must stay inside one interconnect domain, use [exclusive topology](/docs/features/exclusive-topology). RBG does not configure the engine's communication protocol itself: initialization ports, network routes, and RDMA devices still have to agree across nodes.

## Validation

After replacing the image, apply this manifest in a test namespace using the default Stateful native backend:

```bash
kubectl apply -f multi-engine.yaml
kubectl get roleinstanceset multi-engine-inference
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o wide
kubectl exec multi-engine-inference-0-0 -c engine -- printenv RBG_LWP_GROUP_SIZE RBG_LWP_WORKER_INDEX RBG_LWP_LEADER_ADDRESS
kubectl exec multi-engine-inference-0-1 -c engine -- printenv RBG_LWP_GROUP_SIZE RBG_LWP_WORKER_INDEX RBG_LWP_LEADER_ADDRESS
kubectl logs multi-engine-inference-0-0 -c engine --tail=100
```

Check the deployment from placement to initialization:

1. Verify that the two Pods are on separate nodes, each requests eight GPUs, and the total is 16.
2. Confirm both members agree on group size and Leader address, while their indexes differ.
3. Look for tensor parallelism 16 and successful distributed initialization in the Leader's logs.

If initialization blocks, the usual suspects are GPU allocation and memory, image/model compatibility, DNS and port reachability, member indexes, model files, and network logs. Start with the logs before changing the RBG fields.

Wait for both members to be Ready, then forward directly to the Leader for a test (keep this terminal open):

```bash
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl port-forward pod/multi-engine-inference-0-0 8000:8000
```

In another terminal:

```bash
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.8-2.4t-a95b","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":256,"temperature":0}'
```

One planning note before you scale: the required anti-affinity in this manifest separates every Pod of the role, including Pods belonging to different instances. Two instances therefore need four eligible eight-GPU nodes. Preserve this manifest for later recovery exercises.

References: [multi-node SGLang](/docs/examples/multi-nodes/sglang-multi), [multi-node vLLM](/docs/examples/multi-nodes/vllm-multi).
