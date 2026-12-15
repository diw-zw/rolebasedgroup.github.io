---
title: "原地更新与调度"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

沿用[单节点部署](./standalone.md)：`single-engine` 的 `inference` 角色，一个四卡 TP4 Pod，DeepSeek V4.1 Flash，HTTP 8999。本章只修改引擎镜像，command、args、模型 PVC、卷、探针和资源请求保持不变。使用测试命名空间，并准备另一个已核对同一模型及硬件兼容性的 GPU 版 SGLang 镜像。

之所以配置原地更新，是为了继续使用节点上已有的产物。如果 Pod 被替换并调度到其他节点，主机路径上的权重、页缓存和编译产物可能不再可达，引擎需要重新准备。原地更新让 Pod 留在原节点，通过重启容器代替替换整个 Pod。

这并不会让镜像拉取消失。Kubernetes 仍会按镜像引用和拉取策略拉取新镜像；节点上没有该镜像时，下载仍会发生。如果主要问题是镜像下载时间，应使用[部署前预热](./warmup.md)。另一个代价是服务连续性：原地更新表示同一个 Pod 内重启容器，并不表示引擎进程或 GPU 上的缓存能存活。

单副本、零 surge 没有冗余容量：即使 Pod UID 保留，容器重启仍会中断服务。要求持续接流量时，先扩为两个健康副本（合计 8 张 GPU，PVC 支持并发挂载），并确认单个副本足以承担负载。

把以下更新策略加到已有角色，保留完整 Pattern 和模板：

```yaml
name: inference
replicas: 1
annotations:
  rbg.workloads.x-k8s.io/role-inplace-scheduling: Preferred
  rbg.workloads.x-k8s.io/role-inplace-scheduling-granularity: Pod
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    maxUnavailable: 1
    maxSurge: 0
    inPlaceUpdateStrategy:
      gracePeriodSeconds: 30
```

先保存旧镜像，再只修改角色策略。这样镜像 revision 提交之前，滚动行为已经生效。JSON Patch 沿用前章的单角色结构，`test` 拒绝角色不匹配的情况：

```bash
export BASE_IMAGE="$(kubectl get rbg single-engine -o jsonpath='{.spec.roles[0].standalonePattern.template.spec.containers[0].image}')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-update.json
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"add","path":"/spec/roles/0/annotations","value":{"rbg.workloads.x-k8s.io/role-inplace-scheduling":"Preferred","rbg.workloads.x-k8s.io/role-inplace-scheduling-granularity":"Pod"}},
  {"op":"add","path":"/spec/roles/0/rolloutStrategy","value":{"type":"RollingUpdate","rollingUpdate":{"type":"InPlaceIfPossible","maxUnavailable":1,"maxSurge":0,"inPlaceUpdateStrategy":{"gracePeriodSeconds":30}}}}
]'
```

前章基础清单没有角色注解；若已有其他注解，应在补丁中保留，不要覆盖整个映射。另外，添加策略本身也可能生成配置 revision；请等它完成后再提交镜像变更。

<BestPracticeDiagram kind="inplace" />

图：U1/U2 表示不同 Pod UID，v1/v2 表示不同镜像版本。第一条路径保留 Pod 身份，但会重启容器；第二条路径改变 Pod 身份，成功回到原节点时可复用节点文件。两者都不保证保留进程或 GPU 缓存。

## 更新路径和容量预算

- `InPlaceIfPossible` 对支持的镜像变更保留 Pod、重启容器；超出支持范围时回退重建。
- 修改参数、环境变量、卷、端口、资源或增删容器，应按可能重建规划。
- `RecreatePod` 明确选择重建；不再使用已废弃的 `InPlaceOnly`。
- `maxUnavailable: 1` 限制不可用实例数，多 Pod 实例应按完整实例估算失去的容量。
- `maxSurge: 0` 不增加额外实例；允许额外实例的配置需要预留设备和内存，并核对实际后端支持。

原地更新前，控制器通过 Readiness Gate 将 Pod 标记为不可接流量，等待 `gracePeriodSeconds` 再更新镜像。30 秒只是示例值，应结合最长请求、Router 的摘流行为和重试能力选择。不要把这个等待时间当作业务排空成功的证明；它不代替删除时的 `terminationGracePeriodSeconds`，也不代替[生命周期钩子](./runtime-hooks.md)。

## 节点亲和的取舍

| 配置 | 行为与适用条件 |
| --- | --- |
| `Preferred` | 优先历史节点，不可满足时允许其他节点；适合需要故障迁移的服务 |
| `Required` | 必须历史节点，故障或资源不足时可能持续 Pending；只用于能接受此约束的场景 |
| `Pod` 粒度 | 稳定身份的成员回到自己的历史节点，适合 Leader/Worker 各自的模型分片 |
| `Component` 粒度 | 允许落在同组件的历史节点集合，适合 Stateless 可替代成员 |

节点亲和提高的是复用机会，并不创造复用本身。模型权重、页缓存和持久化到节点的编译文件，只有在仍存在、路径一致且版本兼容时才有价值。GPU 显存中的 KV Cache、进程内缓存和 GPU 上下文不能因为“Pod 没有迁移”就假设被保留；共享缓存还要求引擎后端支持。

## 修改镜像，观察容器重启

新镜像使用已经验证的不可变 tag 或 digest，不要替换成无关示例镜像。`jq` 会基于 Shell 变量生成正确转义的 JSON 补丁：

```bash
export NEW_IMAGE='YOUR_TESTED_SGLANG_GPU_IMAGE'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-update.json
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$NEW_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

观察到新镜像和容器完成重启后再停止监听。提交后立即显示的 Ready 可能仍是旧容器状态，因此请继续执行下面的检查，而不是看到第一个绿色状态就结束：

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-after-update.json
jq -r '.items[] | [.metadata.name,.metadata.uid,.spec.nodeName,.spec.containers[0].image,.status.containerStatuses[0].imageID,.status.containerStatuses[0].restartCount] | @tsv' single-before-update.json single-after-update.json
kubectl get roleinstance single-engine-inference-0 -o yaml
kubectl logs single-engine-inference-0 -c engine --tail=200
```

支持的纯镜像更新应保持 Pod UID 和节点不变，容器 image ID 变化，重启计数增加。必要时重启端口转发，重复[8999 健康与聊天请求](./standalone.md)，检查错误、回答质量、模型启动时间和首 token 延迟（TTFT，Time To First Token）。保留 UID 本身既不能证明模型就绪，也不能证明缓存命中。

## 新镜像失败时恢复

不要带着故障基线进入灰度演练。先恢复演练前保存的镜像：

```bash
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$BASE_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
```

确认旧镜像真正重启并就绪，再重复同一请求。回退阻塞时按[暂停与回滚](./rollback.md)排查。更新被接受后，把镜像和策略写回 `single-engine.yaml`，否则后续 apply 可能覆盖演练结果。后续章节沿用这个健康部署，不改变模型和四卡拓扑。

延伸阅读：[上游原地更新与调度实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/04-configuring-inplace-update-and-scheduling-policies.md)、[更新策略](/zh-CN/docs/features/update-strategy)。
