---
title: "角色协同扩容与更新"
---

## 前言

从[PD 分离](./pd-discovery.md)的健康部署开始：`pd-inference` 的 Prefill、Decode 各有一个四卡 TP4 Pod，Router 在 8000 提供服务。本章把两类引擎从各一个扩为各两个实例，Router 保持一个。共享 `pd-engine` RoleTemplate、模型路径、RDMA 配置和端口均保持不变。

本章要解决的问题是时序。如果 Prefill 先扩容成功，而 Decode 迟迟拿不到资源，新的 Prefill 容量并不能端到端处理请求，只是占着 GPU 等待另一个角色。`CoordinatedPolicy` 限制的是创建、扩容和更新过程中，各角色之间允许拉开多大进度差。

集群资源也要按两边同时扩容准备：合计 16 张 GPU（比原部署增加 8 张）、额外两份 RDMA 资源、足够的 CPU 和节点内存，以及支持四个 Pod 同时只读挂载的存储。请使用测试命名空间和 `kubectl`、`jq`，演练期间停用会竞争写入的自动扩缩容和 GitOps。修改副本前，先用前章端口转发记录一次成功请求，留下可用基线。

下文策略使用 `50%`，对应目标两个实例中的一个。这是演练值，生产环境请按实际容量选择。

## 策略绑定与配置

下面是完整策略对象，目标 RBG 必须已经包含 `prefill`、`decode` 角色。绑定遵循三条规则：策略和 RBG 名称相同、命名空间相同，且一个 RBG 至多绑定一个策略。RBG 中不需要添加引用。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: CoordinatedPolicy
metadata:
  name: pd-inference
spec:
  policies:
    - name: pd
      roles: [prefill, decode]
      strategy:
        scaling:
          maxSkew: "50%"
          progression: OrderReady
        rollingUpdate:
          maxSkew: "50%"
          maxUnavailable: 1
```

| 配置 | 控制范围与取舍 |
| --- | --- |
| `scaling.maxSkew` | 首次创建和后续扩容的进度差，使用百分比；不约束缩容 |
| `scaling.progression: OrderScheduled` | 当前批次完成调度后继续，模型可能还未加载 |
| `scaling.progression: OrderReady` | 当前批次就绪后继续，启动慢或探针失败会阻塞后续批次 |
| `rollingUpdate.maxSkew` | 更新进度差；选择值时考虑两边副本数及单个实例占比 |
| `rollingUpdate.maxUnavailable` | 覆盖协同角色自身的不可用预算，按各角色换算，不是共享的全局预算 |

目标为每角色两个实例时，百分比会变得具体：一个就绪实例对应 50%，两个对应 100%。`OrderReady` 要求当前批次就绪后，才允许继续创建更多实例。实例数是离散的，请观察 RBG 实际创建的批次，不要期待比例在每个时刻都精确成立。

用于生产前，还要一起检查 `partition`、`paused` 和各角色自身的更新策略。策略级不可用预算或分区约束，会改变角色最终遵循的约束。详见[协同策略](/zh-CN/docs/features/coordinated-policy)。

## 先应用策略，再同时修改目标

将完整策略保存为 `pd-coordination.yaml`。先应用策略，再修改 RBG 目标，确保扩容开始前新约束已经生效。下列命令沿用前章的角色顺序（Prefill、Decode、Router）；`test` 操作会在顺序不一致时拒绝补丁，避免误改另一个角色。不要用包含不完整 `roles` 数组的 merge patch。

```bash
kubectl get rbg pd-inference -o yaml > pd-before-scale.yaml
kubectl apply -f pd-coordination.yaml
kubectl patch rbg pd-inference --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"prefill"},
  {"op":"test","path":"/spec/roles/1/name","value":"decode"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":2},
  {"op":"replace","path":"/spec/roles/1/replicas","value":2}
]'
kubectl get roleinstanceset -l rbg.workloads.x-k8s.io/group-name=pd-inference -w
```

观察到两类子 RoleInstanceSet 的期望数量均达到两个后停止监听，再等待四个引擎 Pod：

```bash
kubectl wait --for=condition=Ready pod/pd-inference-prefill-0 pod/pd-inference-prefill-1 pod/pd-inference-decode-0 pod/pd-inference-decode-1 --timeout=30m
kubectl get configmap pd-inference -o yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -o wide
```

滚动完成后确认：

1. 四个引擎 Pod 各申请 4 张 GPU，TP4 参数未变化。
2. 发现文件包含四个地址。
3. Router 仍处于就绪状态。

如果进度停止，先不要急着放宽策略。先检查子对象期望数、Pending/NotReady Pod、GPU/RDMA 分配、探针和事件。策略可能只是暴露了真实的资源或就绪问题。

原 Router 使用固定角色 DNS 地址。扩容 RBG 不会让 Router 自动注册所有 DNS 返回地址。请读取 Router Pod 内的 `/etc/rbg/config.yaml`，再按已验证 Router 版本的后端配置、注册或重载流程，把每个就绪实例纳入进来。只有确认 Router 后端列表和逐实例请求日志后，才能认为新增容量可用。如果尚未实现发现刷新，本次演练只验证调度和就绪，然后缩回，不要宣称流量容量增加。

## 可选：整组调度

有时问题不是角色进度差，而是准入顺序：一个角色先拿到资源，另一个仍在排队，谁都推进不了。需要多个角色一起获得资源时，可在策略中加入 Gang 调度。以下是 `strategy` 节选，要求已经安装兼容的 Volcano（参考示例使用 1.14 及以上）并配置工作负载调度器：

```yaml
scheduling:
  gang:
    minReplicas:
      prefill: 1
      decode: 1
```

这里的数量是角色实例数；多 Pod 实例的资源要按成员总数计算。RBG 通过 PodGroup 表达约束，能否被调度由调度器判断。协调策略不会凭空创建资源，也不能修复拓扑或网络配置。

## 验证

```bash
kubectl get coordinatedpolicy pd-inference -o yaml
kubectl get rbg pd-inference -o yaml
kubectl get roleinstanceset -l rbg.workloads.x-k8s.io/group-name=pd-inference
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -o wide
kubectl get events --sort-by=.lastTimestamp
```

通过 Router 重复[PD 请求](./pd-discovery.md)，确认 Mooncake 传输成功，刷新后端后新增实例收到请求。启用 Gang 调度时额外检查 `podgroups.scheduling.volcano.sh` 和调度事件。

## 恢复各一个实例的基线

先停止测试负载，再修改目标。按已配置的 Router/runtime 流程排空新增实例，然后同时降低两个目标：

```bash
kubectl patch rbg pd-inference --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"prefill"},
  {"op":"test","path":"/spec/roles/1/name","value":"decode"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":1},
  {"op":"replace","path":"/spec/roles/1/replicas","value":1}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=pd-inference -w
```

等待新增 Pod 退出、GPU 释放，恢复 Router 原后端配置，再验证请求。这一步不可省略，因为扩容协同约束的是扩容和更新，不约束缩容。前章 Mooncake 场景中 Decode 重启可能需要重启 Prefill；请使用已验证的跨角色恢复流程，不要假设协同策略会代为执行。如果决定保留新目标，请写回源清单，否则后续 apply 可能覆盖演练结果。

延伸阅读：[上游协作策略实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/07-configuring-coordinated-policy.md)、[滚动更新实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/03-configuring-rolling-updates.md)、[Gang 调度](/zh-CN/docs/features/gang-scheduling)。
