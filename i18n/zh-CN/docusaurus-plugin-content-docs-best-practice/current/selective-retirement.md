---
title: "指定实例下线"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

沿用健康的[单节点服务](./standalone.md)，可以保留[原地更新策略](./inplace-update.md)和[运行时注入](./runtime-hooks.md)。每个 `inference` 实例仍使用 DeepSeek V4.1 Flash、4 张 GPU、TP4、HTTP 8999。

本章处理的是运维事件，不是版本发布。当某个实例或其所在节点行为异常时，默认缩容顺序不一定会选中它。指定下线让团队明确说出要移除的序号，等待它完成排空，并在之后恢复容量时控制跳过哪个身份。

预留合计 12 张 GPU（比单实例增加 8 张）、CPU 与节点内存，模型 PVC 支持三个 Pod 同时只读挂载。确认两个存活实例足以承担测试负载后再继续。如果启用了生命周期钩子，请确认独立处理程序正常工作。使用测试命名空间、`kubectl` 和 `jq`。

开始时没有历史排除序号或已提交的稀疏成员。保持镜像、模型和 Pod 模板不变，扩为三个实例：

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

重复[8999 请求](./standalone.md)，记录健康基线。

## 下线选定的实例

下线实例 1 时，要在同一次修改中把副本数设为两个并排除序号 1；如果分开修改，第一轮缩容会先移除另一个未指定的成员。下方角色节选只展示变化；保留其他注解、runtime 引用及引擎配置：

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

## 等待提交，再恢复容量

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

当子 RoleInstanceSet 显示 `spec.replicas: 2` 和 `rbg.workloads.x-k8s.io/committed-skip-ordinals: "1"`，表示控制器已提交目标成员集合。这不等于下线已经完成。请等待实例 1 和 Pod 退出，检查排空与设备释放，并与 `single-before-retire.json` 对比存活成员 UID。

如果这个实例异常是因为节点故障，恢复容量的同时还要处理节点本身：确认节点已修复或已被隔离。移除实例不会修复节点，也不能阻止调度器之后继续使用它。

## 恢复连续成员集合

后续发布演练需要连续的三个实例。先移除排除项，停止未来的排除选择：

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"remove","path":"/spec/roles/0/annotations/rbg.workloads.x-k8s.io/excluded-ordinals"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
```

移除输入排除不会把已提交的稀疏成员自动恢复为连续集合。降级或迁移前，请按[指定下线文档](/zh-CN/docs/features/selective-scale-down)恢复兼容的连续成员。恢复后确认身份 `[0,1,2]` 存在且就绪。

收尾时，先停止测试负载、排空其他实例，再缩回一个健康实例。摘流、排空、数据迁移和卷清理请结合[删除前钩子](./runtime-hooks.md)处理。

延伸阅读：[Stateful 指定下线](/zh-CN/docs/features/selective-scale-down)、[运行时集成与生命周期钩子](./runtime-hooks.md)、[单实例部署](./standalone.md)。
