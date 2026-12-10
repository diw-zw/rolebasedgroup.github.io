---
id: exclusive-topology
title: 独占拓扑
---

独占拓扑（Exclusive Topology）让 RoleBasedGroup 或 RoleBasedGroupSet 将参与运行的 Pod 限制在某个拓扑域内，例如节点、机架或可用区。这对角色之间需要低延迟通信，或需要保证数据局部性的分布式应用非常有用。

## 工作原理

控制器使用 Pod 标签 `rbg.workloads.x-k8s.io/group-uid` 识别一个组。对于启用了独占拓扑的角色，控制器会为同组 Pod 添加 required Pod affinity，并为带该标签的其他组添加 required Pod anti-affinity。在同一命名空间内，即使另一个 RoleBasedGroup 未启用独占拓扑，也无法共享该拓扑域。因此除了命名空间内已被其他组占用的域之外，还需要为每个并发运行的独占组规划一个可用拓扑域。一个先调度的普通组如果占用了最后一个可用域，可能导致独占组处于 Pending 状态。

这些规则不会排除没有 `group-uid` 的 Pod 或其他命名空间中的 Pod。它们只在 Pod 调度时生效，后续条件变化时不会驱逐已运行的 Pod。拓扑域可以是节点、可用区，或由节点标签定义的其他域；部分集群将 required Pod anti-affinity 限制为 `kubernetes.io/hostname`。

## 注解

启用独占拓扑，需在 RoleBasedGroup 上添加以下注解：

```yaml
rbg.workloads.x-k8s.io/group-exclusive-topology: "<topology-key>"
```

常用拓扑键包括：

- `kubernetes.io/hostname` - 将所有 Pod 调度到同一节点
- `topology.kubernetes.io/zone` - 将所有 Pod 调度到同一可用区
- `topology.kubernetes.io/region` - 将所有 Pod 调度到同一地域

## 对特定角色禁用独占拓扑

如需为某个角色跳过独占拓扑亲和性注入，可在该角色的模板上添加以下注解：

```yaml
rbg.workloads.x-k8s.io/role-disable-exclusive: "true"
```

该角色仍保留其组标签，因此它的 Pod 仍可作为同组中启用独占拓扑角色的亲和性目标。如果同组 Pod 已经占据多个拓扑域，启用独占拓扑的角色可以跟随其中任意一个域。

## 示例：带独占拓扑的 RoleBasedGroup

[rbg-with-exclusive-topology 示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scheduling/exclusive-topology.yaml)演示了如何在 RoleBasedGroup 中使用独占拓扑，确保所有角色调度到同一节点。

在该示例中，由于使用了 `kubernetes.io/hostname` 拓扑键，所有 Pod（leader、worker 等）都会调度到同一节点。

## 示例：带独占拓扑的 RoleBasedGroupSet

RoleBasedGroupSet 将独占拓扑能力扩展到多个组，每个组独占一个拓扑域。示例见 [rbgs-exclusive-topology.yaml](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbgs/rbgs-exclusive-topology.yaml)。

在该示例中：

- 会创建 3 个 RoleBasedGroup（由 `replicas: 3` 指定）
- 每个 RoleBasedGroup 的 Pod 调度到各自独立的节点
- 每个 RoleBasedGroup 内部的所有 Pod 共置在同一节点

## 存量工作负载

在运行中的 RBG 上启用或修改独占拓扑会改变其 Pod 模板，并可能替换 Pod。控制器升级时，会把已配置的 RoleInstanceSet、Deployment、StatefulSet 和 LeaderWorkerSet 工作负载中生成的 `group-unique-hash` 亲和性选择器替换为 `group-uid`。这可能替换它们的 Pod，包括作为临时方案而带旧标签模板的运行中 Pod。升级后，对新调度的 Pod（包括未加注解的组的 Pod）启用命名空间范围内的互斥。

升级前，请确认替换 Pod 能同时满足配置拓扑键下的同组亲和性与跨组反亲和性。使用 `group-unique-hash` 临时方案的组，可能已经与同命名空间中的另一个 RBG 共享了拓扑域。升级后，另一个 RBG 的 Pod 可能会阻止替换 Pod 调度到该域。如果没有满足两条规则的可用域，替换 Pod 会一直处于 Pending，单副本角色可能因此不可用。即使别处有空闲域，只要同组 Pod 仍留在共享域中，该域也可能不可用，因为 required affinity 会跟随这些 Pod。

存量工作负载的选择器会被保留。如果某个已有选择器固定了冲突的 `group-uid`，该角色的调和会在应用工作负载前停止，控制器会在 RoleBasedGroup 上以 `FailedReconcileWorkload` Warning 事件报告冲突。为受影响的角色禁用独占拓扑，即可用该选择器恢复调和。当 required Pod affinity 与 anti-affinity 已都使用该拓扑键时，控制器会按原样使用这些规则。

## 使用场景

1. **分离式推理**：将 Prefill 与 Decode 部署在同一节点，降低 PD 间通信开销
2. **高性能计算**：将相关计算任务放在同一物理硬件上
3. **多 GPU 工作负载**：确保张量并行 Pod 位于同一节点以获得高速互联

## 收益

- **降低网络延迟**：共置的 Pod 通信网络开销最小
- **提升性能**：相关工作负载受益于数据局部性
- **资源效率**：通过将相关工作负载分组，更好地利用节点资源
- **简化管理**：对分布式应用进行逻辑分组
