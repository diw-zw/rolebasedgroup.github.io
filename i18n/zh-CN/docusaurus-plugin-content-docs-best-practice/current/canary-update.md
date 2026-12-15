---
title: "镜像灰度发布"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

沿用健康的[单节点服务](./standalone.md)，最好已经配置[原地更新策略](./inplace-update.md)。每个 `inference` 实例仍使用 DeepSeek V4.1 Flash、4 张 GPU、TP4、HTTP 8999。

本章处理的是新镜像发布。团队不希望所有实例同时切换：先更新一个实例，与旧版本对比，通过后再扩大范围。滚动更新的 `partition` 提供这个范围；流量隔离是另一件事，需要在 partition 之外单独配置。

预留合计 12 张 GPU（比单实例增加 8 张）、CPU 与节点内存，模型 PVC 支持三个 Pod 同时只读挂载。使用测试命名空间、`kubectl` 和 `jq`。

保持镜像、模型和 Pod 模板不变，扩为三个实例：

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

观察到 Pod 0、1、2 均创建后停止监听，再等待就绪：

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-1 pod/single-engine-inference-2 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-canary.json
```

重复[8999 请求](./standalone.md)，记录健康基线。

## 先升级一个实例

对连续成员 `[0,1,2]`，以下角色配置保留前两个排序位置，只允许实例 2 更新：

```yaml
name: inference
replicas: 3
rolloutStrategy:
  type: RollingUpdate
  rollingUpdate:
    type: InPlaceIfPossible
    partition: 2
    maxUnavailable: 1
```

先保存健康的三实例配置，保证灰度前状态可以恢复。然后把新镜像和 `partition: 2` 同时提交。将下方镜像替换为与同一模型兼容、已经验证的不可变 GPU 版 SGLang 镜像；本次只做镜像灰度：

```bash
kubectl get rbg single-engine -o json > single-before-canary.json
export NEW_IMAGE='YOUR_TESTED_SGLANG_GPU_IMAGE'
kubectl patch rbg single-engine --type=json -p="$(jq -nc --arg image "$NEW_IMAGE" '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"add",path:"/spec/roles/0/rolloutStrategy",value:{type:"RollingUpdate",rollingUpdate:{type:"InPlaceIfPossible",partition:2,maxUnavailable:1,maxSurge:0,inPlaceUpdateStrategy:{gracePeriodSeconds:30}}}},
  {op:"replace",path:"/spec/roles/0/standalonePattern/template/spec/containers/0/image",value:$image}
]')"
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,IMAGE:.spec.containers[*].image'
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
```

等待实例 2 的实际镜像、容器重启和就绪状态变化；不要把旧的 Ready 条件当作完成。解读 `partition` 时要按排序后的位置计数，而不是直接比较实例序号：降为 1 后允许实例 1、2 更新，降为 0 后允许全部更新。`partition` 也不会自动分配灰度请求比例；要控制哪些请求打到灰度实例，需要 Router 定向流量或独立实例入口。

同时检查 `paused`、角色不可用预算和 `CoordinatedPolicy` 的升级进度约束。实例进入可更新范围，不代表立即开始更新。

<BestPracticeDiagram kind="canary" />

图：绿色且标注“允许更新”的方框可进入更新，其余标注“保留配置”。对于 `[0,1,2]`，分界按排序位置计算，不直接比较原始序号。允许更新不等于立即执行，也不表示灰度流量比例。

## 验证与扩大范围

先比较 revision、镜像和就绪状态：实例 0、1 保留旧镜像，2 使用新镜像。然后直接转发灰度 Pod，保持终端运行：

```bash
kubectl port-forward pod/single-engine-inference-2 19002:8999
```

另一个终端测试：

```bash
curl -fsS http://127.0.0.1:19002/health
curl -fsS http://127.0.0.1:19002/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"请用一句话介绍 Kubernetes。"}],"max_tokens":256,"temperature":0}'
```

再另选本地端口直接转发实例 0，发送同一请求作对比，检查回答、错误、首 token 延迟和输出 token 间隔。需要注意，普通 Service 会访问任意就绪副本，包括灰度实例，它不隔离生产流量，也不设置百分比。本次仅使用测试流量；生产灰度需提前配置独立流量选择。

通过验收后逐步扩大范围：

```bash
kubectl patch rbg single-engine --type=json -p='[{"op":"test",path:"/spec/roles/0/name",value":"inference"},{"op":"replace","path":"/spec/roles/0/rolloutStrategy/rollingUpdate/partition","value":1}]'
```

确认实例 1 的新镜像和请求正常后，再把 partition 改为零更新实例 0。任何一步失败，都保留当前分区，转到[暂停与回滚](./rollback.md)。

收尾时，先停止测试负载、排空其他实例，再缩回一个健康实例。若保留三个实例，将接受的镜像、副本数和策略写回 `single-engine.yaml`。保留 `single-before-canary.json`，供下一章回滚使用。

延伸阅读：[滚动更新实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/03-configuring-rolling-updates.md)、[更新策略](/zh-CN/docs/features/update-strategy)、[发布暂停与回滚](./rollback.md)。
