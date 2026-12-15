---
title: "实例下线与灰度发布"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

沿用健康的[单节点服务](./standalone.md)，可以保留[原地更新策略](./inplace-update.md)和[运行时注入](./runtime-hooks.md)。每个 `inference` 实例仍使用 DeepSeek V4.1 Flash、4 张 GPU、TP4、HTTP 8999。本章要完成两个运维目标：不依赖缩容顺序，下线一个指定实例；再把新镜像先发布到其中一个实例，而不是全部实例。

演练按阶段推进：先扩为三个，再下线身份 1，形成稀疏身份集合，最后对这个集合中的一个实例做灰度。准备测试命名空间、`kubectl` 和 `jq`。

预留合计 12 张 GPU（比单实例增加 8 张）、CPU 与节点内存，模型 PVC 支持三个 Pod 同时只读挂载。确认两个存活实例足以承担测试负载后再继续。如果启用了生命周期钩子，请确认独立处理程序正常工作。

开始时没有历史排除序号或已提交的稀疏成员。保持镜像、模型和 Pod 模板不变，扩为三个：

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
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o json > single-before-retire.json
```

重复[8999 请求](./standalone.md)，记录健康基线。下线实例 1 时，要在同一次修改中把副本数设为两个并排除序号 1；如果分开修改，第一轮缩容会先移除另一个未指定的成员。下方角色节选只展示变化；保留其他注解、runtime 引用及引擎配置：

```yaml
name: inference
replicas: 2
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
  rbg.workloads.x-k8s.io/excluded-ordinals: "1"
```

这是原生 Stateful RoleInstanceSet 的 Alpha 能力，不适用于 Stateless、其他后端、RBGSet 模板及 RBGSet 管理的 RBG。无需额外 feature flag，但所有活动控制器和 CRD 必须支持该功能。

这两个字段回答的是不同问题。`replicas` 决定保留多少实例；排除序号决定缩容时优先移除哪些身份、后续扩容时跳过哪些身份。只修改排除列表且保持副本数不变，不会替换已有实例。缩容只移除需要的数量；排除成员优先，同一优先级从最大序号开始。

<BestPracticeDiagram kind="retire" />

图：三个外框依次表示初始、指定下线和再次扩容，箭头连接阶段。每个阶段上方展示副本数与排除项，下方展示 RoleInstanceSet（RIS）的配置。数字表示实例身份，不是连续数组中的位置。目标提交后，还需确认实例 1 已退出、请求已排空且设备已释放，再进入扩容阶段。

## 等待提交，再扩容

补丁读取并保留已有角色注解：

```bash
kubectl patch rbg single-engine --type=json -p="$(kubectl get rbg single-engine -o json | jq -c '[
  {op:"test",path:"/spec/roles/0/name",value:"inference"},
  {op:"add",path:"/spec/roles/0/annotations",value:((.spec.roles[0].annotations // {}) + {"rbg.workloads.x-k8s.io/role-instance-pattern":"Stateful","rbg.workloads.x-k8s.io/excluded-ordinals":"1"})},
  {op:"replace",path:"/spec/roles/0/replicas",value:2}
]')"
kubectl get roleinstanceset single-engine-inference -o yaml
kubectl get roleinstance -l 'rbg.workloads.x-k8s.io/group-name=single-engine,rbg.workloads.x-k8s.io/role-name=inference'
```

当子 RoleInstanceSet 显示 `spec.replicas: 2` 和 `rbg.workloads.x-k8s.io/committed-skip-ordinals: "1"`，表示控制器已提交目标成员集合。这不等于下线已经完成。请等待实例 1 和 Pod 退出，检查排空与设备释放，并与 `single-before-retire.json` 对比存活成员 UID。确认之后再扩为三个并保留排除配置，目标成员变为 `[0,2,3]`：

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

观察到 Pod 3 创建后停止监听，再执行：

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-2 pod/single-engine-inference-3 --timeout=30m
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o wide
```

实例 1 应保持不存在。之所以要求显式等待，是因为连续快速的缩扩操作可能被合并，实例 1 未必真的经过下线过程。

缩容期间目标容量暂时下降，而扩出的实例还需要时间加载模型。确认剩余容量能接住流量；新 Pod 需要旧 Pod 的设备时，应等待旧实例释放。摘流、排空、数据迁移和卷清理请结合[删除前钩子](./runtime-hooks.md)处理。

`committed-skip-ordinals` 是控制器维护的已提交成员状态，不是输入配置的副本，不要直接修改。移除角色的排除注解只会停止未来的排除选择，不会把已提交的稀疏成员恢复为连续集合。降级前，请按[指定下线文档](/zh-CN/docs/features/selective-scale-down)恢复兼容的连续成员集合。

## 先升级一个实例

灰度升级让少量实例先运行新配置。对稀疏成员集合 `[0,2,3]`，以下角色配置保留前两个排序位置，只允许实例 3 更新：

```yaml
name: inference
replicas: 3
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
  rbg.workloads.x-k8s.io/excluded-ordinals: "1"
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

等待实例 3 的实际镜像、容器重启和就绪状态变化；不要把旧的 Ready 条件当作完成。解读 `partition` 时要按排序后的位置计数，而不是直接比较实例序号：降为 1 后允许实例 2、3 更新，降为 0 后允许全部更新。`partition` 也不会自动分配灰度请求比例；要控制哪些请求打到灰度实例，需要 Router 定向流量或独立实例入口。

同时检查 `paused`、角色不可用预算和 `CoordinatedPolicy` 的升级进度约束。实例进入可更新范围，不代表立即开始更新。

<BestPracticeDiagram kind="canary" />

图：绿色且标注“允许更新”的方框可进入更新，其余标注“保留配置”。对于 `[0,2,3]`，分界按排序位置计算，不直接比较原始序号。允许更新不等于立即执行，也不表示灰度流量比例。

## 验证与扩大范围

先比较 revision、镜像和就绪状态：实例 0、2 保留旧镜像，3 使用新镜像。然后直接转发灰度 Pod，保持终端运行：

```bash
kubectl port-forward pod/single-engine-inference-3 19003:8999
```

另一个终端测试：

```bash
curl -fsS http://127.0.0.1:19003/health
curl -fsS http://127.0.0.1:19003/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"Describe Kubernetes in one sentence."}],"max_tokens":256,"temperature":0}'
```

再另选本地端口直接转发实例 0，发送同一请求作对比，检查回答、错误、首 token 延迟和输出 token 间隔。需要注意，普通 Service 会访问任意就绪副本，包括灰度实例，它不隔离生产流量，也不设置百分比。本次仅使用测试流量；生产灰度需提前配置独立流量选择。

通过验收后逐步扩大范围：

```bash
kubectl patch rbg single-engine --type=json -p='[{"op":"test","path":"/spec/roles/0/name","value":"inference"},{"op":"replace","path":"/spec/roles/0/rolloutStrategy/rollingUpdate/partition","value":1}]'
```

确认实例 2 的新镜像和请求正常后，再把 partition 改为零更新实例 0。任何一步失败，都保留当前分区，转到[暂停与回滚](./rollback.md)。

收尾时先停止测试负载、排空其他实例，再缩回一个健康实例。在理解已提交成员之前，保留排除序号 1；移除输入排除不会自动恢复连续成员。若保留三个实例，将接受的镜像、副本数、排除项和策略写回 `single-engine.yaml`。保留 `single-before-canary.json`，供下一章回滚使用。

延伸阅读：[Stateful 指定下线](/zh-CN/docs/features/selective-scale-down)、[滚动更新实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/03-configuring-rolling-updates.md)、[更新策略](/zh-CN/docs/features/update-strategy)。
