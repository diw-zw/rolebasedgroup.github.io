---
title: "多机实例部署"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 副本扩容与实例扩展

总会有一个阶段，模型在单机内存里放不下了。这个时候增加 `replicas` 并没有帮助：每个副本仍然是一个单 Pod 引擎，仍然超过单节点容量。真正需要变大的是实例本身，让它的计算跨多个 Pod。

这正是 `leaderWorkerPattern` 表达的事情。在一个实例内部，RBG 会创建一个 Leader Pod 和若干 Worker Pod，引擎把它们视作同一个分布式执行组。于是两个字段开始描述不同的维度：

- `replicas` 仍然数的是完整实例数；
- `leaderWorkerPattern.size` 数的是一个实例内部的 Pod 总数，包含 Leader。

本例设置 `replicas: 1`、`size: 2`，所以得到的是一个实例，由一个 Leader Pod 和一个 Worker Pod 组成。每个 Pod 使用 8 张 GPU，这个实例合计需要 16 张。如果你改成 `replicas: 2`，Kubernetes 会复制整套两 Pod 引擎，总共需要 32 张 GPU。

将下方完整 RBG 保存为 `multi-engine.yaml`。它把两个成员放到两台八卡节点上，申请 `nvidia.com/gpu` 资源，并以 `--tp-size=16` 运行。验证通过后请保留这个部署：[故障恢复演练](./recovery.md)会继续使用它。

<BestPracticeDiagram kind="multinode" />

图：实例 0 包含两个 Pod，分别部署到两台八卡节点，16 张 GPU 共同参与张量并行；Service 只选择 Leader。实际跨节点部署需要通过亲和性或拓扑约束表达。

应用之前，先把引擎需要的输入准备好：

- 示例模型目录为 `/mnt/local/qwen3.8-2.4t-a95b`，两台节点上要有内容一致、可读且引擎能加载的权重。
- 将 `SGLANG_GPU_IMAGE` 替换为支持该模型、权重精度和 GPU 型号的 SGLang 镜像。16 卡拓扑本身不能证明模型已适配，请在第一次部署前验证这组组合。
- 确认 GPU 显存同时覆盖权重和运行时分配。
- 放通 Pod 之间的初始化端口 29500 以及引擎其他通信端口。

示例还给每个 Pod 配了 64Gi 内存型共享内存卷，并给 Leader 加了健康探针。这些只是起步预算：请按实测启动时间和内存使用调整，而不是照抄本文。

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

## 成员身份与启动参数

| 注入变量 | 本例取值与用途 |
| --- | --- |
| `RBG_LWP_GROUP_SIZE` | 两个 Pod 均为 `2`，传给 `--nnodes` |
| `RBG_LWP_WORKER_INDEX` | Leader 为 `0`，Worker 为 `1`，传给 `--node-rank` |
| `RBG_LWP_LEADER_ADDRESS` | 同一实例的 Leader 地址，拼接初始化端口 |

两个成员故意使用同一份 `sh -c` 脚本。RBG 会注入上表中的变量，Shell 在启动时展开 `${RBG_LWP_GROUP_SIZE}`、`${RBG_LWP_WORKER_INDEX}` 和 `${RBG_LWP_LEADER_ADDRESS}`。因此同一份清单可以同时产出 Leader 和 Worker，不需要写两份 Pod 模板。直接使用 `command`、`args` 时，也可以采用 Kubernetes 的 `$(VAR)` 展开；本例选择 Shell 展开，是因为脚本里还要拼接 Leader 地址和端口。

检查引擎参数时，请把两个尺度分开：`--tp-size=16` 对应实例内的 16 张 GPU，`--nnodes=2` 对应的是两个 Pod 成员。如果使用张量加流水线的混合并行或其他方案，参数与成员的对应关系要遵循引擎自己的规则。

还有一个容易忽略的点：每个 Pod 申请 8 张 GPU，并不会自动把两个 Pod 放到不同机器上。如果两个成员落在同一台节点上，实例就拿不到你规划的资源。请像清单里那样用反亲和明确表达部署位置；在意互联位置时，再改用拓扑约束。

## 请求路径与调度

虽然 Worker 同样承担计算，客户端请求只由 Leader 应答。`LeaderOnly` 让角色共享 Service 只选择 Leader，普通请求 Service 也应遵循同样的规则。原生 RoleInstanceSet 后端默认只为 Leader 提供共享服务 DNS 身份，所以不能假设发现 ConfigMap 里列出的每条 Worker 地址都作为服务端点可解析。把 `sharedServiceSelection` 改成 `All` 会同时改变服务选择和 Pod DNS 配置，并可能触发替换，请把它当作一次有意识的变更来评估。

另外两个调度选择取决于集群情况。如果实例需要一次性拿到全部资源，使用[Gang 调度](/zh-CN/docs/features/gang-scheduling)；如果成员必须留在同一个互联域内，使用[独占拓扑](/zh-CN/docs/features/exclusive-topology)。RBG 本身不配置引擎通信协议：初始化端口、网络路由和 RDMA 设备仍需要跨节点保持一致。

## 验证部署

替换镜像后，在测试命名空间部署，使用默认 Stateful 原生后端：

```bash
kubectl apply -f multi-engine.yaml
kubectl get roleinstanceset multi-engine-inference
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=multi-engine -o wide
kubectl exec multi-engine-inference-0-0 -c engine -- printenv RBG_LWP_GROUP_SIZE RBG_LWP_WORKER_INDEX RBG_LWP_LEADER_ADDRESS
kubectl exec multi-engine-inference-0-1 -c engine -- printenv RBG_LWP_GROUP_SIZE RBG_LWP_WORKER_INDEX RBG_LWP_LEADER_ADDRESS
kubectl logs multi-engine-inference-0-0 -c engine --tail=100
```

按从部署位置到初始化的顺序检查：

1. 确认两个 Pod 分布在不同节点，每个 Pod 申请 8 张 GPU，合计 16 张。
2. 确认两个成员的成员总数和 Leader 地址一致，而成员序号不同。
3. 在 Leader 日志中查看张量并行度 16 和分布式初始化是否成功。

如果初始化一直阻塞，常见原因依次是 GPU 分配与显存、镜像与模型兼容性、DNS 与端口连通性、成员序号、模型文件和网络日志。先看日志，再考虑修改 RBG 字段。

等待两个成员 Ready，再直接转发 Leader 端口进行测试，保持该终端运行：

```bash
kubectl wait --for=condition=Ready pod/multi-engine-inference-0-0 pod/multi-engine-inference-0-1 --timeout=30m
kubectl port-forward pod/multi-engine-inference-0-0 8000:8000
```

另一个终端发送请求：

```bash
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.8-2.4t-a95b","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":256,"temperature":0}'
```

扩容前还有一个规划提醒：清单里的硬性反亲和会分开该角色的所有 Pod，包括不同实例的 Pod。因此两个实例需要四台满足条件的八卡节点。请保留这份部署清单，供后续故障恢复演练使用。

延伸阅读：[多机 SGLang](/zh-CN/docs/examples/multi-nodes/sglang-multi)、[多机 vLLM](/zh-CN/docs/examples/multi-nodes/vllm-multi)。
