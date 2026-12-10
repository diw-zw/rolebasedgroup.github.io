---
id: selective-scale-down
title: 有状态的选择性缩容
---

使用角色注解 `rbg.workloads.x-k8s.io/excluded-ordinals` 可以在缩容时优先移除指定实例，并在后续扩容时跳过这些序号。该 Alpha 能力适用于未被 RBGSet 管理的 RBG 上原生 Stateful RoleInstanceSet 角色。无状态角色、其他工作负载后端、RBGSet 模板以及 RBGSet 管理的 RBG 不支持该注解。

无需策略或控制器功能开关。未设置注解、且之前没有已提交的稀疏成员时，缩容保持原有顺序。

## 配置并缩容

从[示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/scaling/selective-scale-down.yaml)开始，它创建三个成员 `[0,1,2]`：

```sh
kubectl apply -f examples/basic/rbg/scaling/selective-scale-down.yaml
```

在同一次更新中设置排除并减少副本：

```sh
kubectl patch rbg selective-scaling --type=json -p='[
  {"op":"add","path":"/spec/roles/0/annotations","value":{"rbg.workloads.x-k8s.io/excluded-ordinals":"1"}},
  {"op":"replace","path":"/spec/roles/0/replicas","value":2}
]'
```

提交后的成员变为 `[0,2]`。也支持先设置排除、再单独修改副本。仅修改排除不会替换任何实例。改造示例时请保留其他角色注解。

读取子 RIS 一次，即可观察提交目标的两部分：

```sh
kubectl get ris selective-scaling-worker -o json |
  jq '{replicas: .spec.replicas, skipped: .metadata.annotations["rbg.workloads.x-k8s.io/committed-skip-ordinals"]}'
```

当对象显示 `replicas: 2` 且 `skipped: "1"` 时，缩容已提交。这并不代表旧实例已完成退出。提交后，保留排除并扩回三个副本：

```sh
kubectl patch rbg selective-scaling --type=json -p='[
  {"op":"replace","path":"/spec/roles/0/replicas","value":3}
]'
```

新目标为 `[0,2,3]`。实例 0 和 2 保持原有身份。提交前的快速缩容/扩容操作可能被控制器合并，不保证移除实例 1。

通过伸缩进行的替换会暂时将期望容量降低被移除的数量；在替换实例就绪前，服务容量可能持续处于较低水平。如果替换 Pod 需要旧实例的 GPU、内存或其他资源，请同时等待旧实例退出。流量排空、数据迁移和 PVC 清理仍是独立操作。对于 leader/worker 角色，一个序号会选中整个 leader/worker 组，并保持配置的组大小。

## 选择规则

取值接受非负 32 位序号和闭区间范围，例如 `"1,3,8-10"`。重复与重叠会被归一化；输入顺序不代表优先级。

- 缩容只移除所需数量：先移除被排除成员，同一优先级内先移除序号最大者，然后是其余序号最大者。
- 扩容保留已提交成员，并补充未被排除的最小未用序号。初始创建同样使用该规则。
- 副本数不变时，编辑或清除注解不会改变成员关系。
- 缺失或不健康的实例会在其已提交序号处恢复。
- 准入控制会拒绝非法取值和不受支持的位置，并给出字段与原因。如果非法输入绕过准入，调和会报告 Warning 事件和失败的 Ready condition。对问题角色的更新会停止，不会回退到默认顺序；其他角色以及已移除工作负载的清理会继续。服务发现保留该角色的已提交目标；若非法角色从未创建子对象，则不发布任何成员。

例如，将副本从五改为三、同时排除 `"1,3"`，会保留 `[0,2,4]`。排除数量可以多于或少于缩容量，也可以包含当前不存在实例的序号。

## 发布与自动伸缩

现有发布策略和弹性伸缩器的副本所有权保持不变。partition 基于排序后的已提交成员列表计数：对于 `[0,2,4]` 和 `partition: 2`，0 和 2 保持旧 revision，4 有资格升级。仅修改排除不会移动该范围、不会改变模板 revision，也不会触发发布。模板回滚会保留当前排除输入和已提交成员关系。

新增的发布 surge 槽位也会跳过当前排除，包括大于最后一个已提交成员的序号。对于成员 `[0,2,4]`、E=`"1,3,5"` 和一个 surge 槽位，新的 surge 使用 6。条件写入器会将 E 镜像到子 RIS 元数据用于该分配；这份输入副本独立于已提交成员关系，不会进入 revision 和 RI/Pod 模板。编辑或删除 E 会保留已创建的 surge 身份，直到正常发布完成，并受配置的 surge 数量预算约束。

服务发现有意立即发布已提交目标：被选中成员会在其实例完成退出前离开发现 ConfigMap。这是一个提前排空信号，不代表消费者已停止流量，也不代表旧实例已退出。

## 禁用与降级

移除角色注解即可禁用后续基于排除的选择。已提交成员会保留。对于 `[0,2,3]`，清除排除仍保持 `[0,2,3]`；之后再扩容到四个可以填补序号 1。

控制器将实际的间隔保存在子 RIS 的独立注解 `rbg.workloads.x-k8s.io/committed-skip-ordinals` 中，与 `spec.replicas` 一起。该记录不是角色排除输入的副本。

子 RIS 对象由控制器管理，不得直接编辑。编辑或删除内部注解会立即改变期望成员关系，且不会自动恢复。没有为其增加基于身份的准入保护。

旧控制器不得运行在存在稀疏 RIS 对象的集群上。降级前，请移除角色输入，扩容越过间隔直到每个子 RIS 的内部记录为空，并等待调和完成。所有活跃控制器副本都必须理解该特性后才能使用排除。

## 修复损坏的已提交记录

无法解析的 `committed-skip-ordinals` 记录会停止成员关系调和，并报告 `InvalidCommittedOrdinals`。仅从角色移除 E 无法修复该记录。也没有自动的稠密回退：删除记录可能改变期望身份并让更高序号成员退出。

这属于特殊的运维修复。请先停止该角色的并发副本和模板编辑，保存 RBG/RIS/RoleInstance 状态，并从可信的历史已提交目标确定期望成员关系。不要仅凭存活实例推断：有些可能缺失、正在终止或属于 surge 实例。修改成员关系前，请检查关联的 Pod/PVC 归属。

以下示例假设角色 0 为 `worker`、已验证目标为三个成员 `[0,2,4]`，且损坏的注解仍存在。每条命令都请使用正确的命名空间。如果角色上存在 E，先移除：

```sh
kubectl get rbg selective-scaling -o yaml > rbg-before-repair.yaml
kubectl patch rbg selective-scaling --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"worker"},
  {"op":"remove","path":"/spec/roles/0/annotations/rbg.workloads.x-k8s.io~1excluded-ordinals"}
]'
kubectl get ris selective-scaling-worker -o json > ris-before-repair.json
kubectl get ri -l rbg.workloads.x-k8s.io/group-name=selective-scaling -o yaml > instances-before-repair.yaml
```

使用 UID、resourceVersion 和副本前置条件恢复已验证记录：

```sh
jq --arg record '1,3' --argjson replicas 3 '[
  {op:"test",path:"/metadata/uid",value:.metadata.uid},
  {op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},
  {op:"test",path:"/spec/replicas",value:$replicas},
  (if $record == "" then
    {op:"remove",path:"/metadata/annotations/rbg.workloads.x-k8s.io~1committed-skip-ordinals"}
   else
    {op:"replace",path:"/metadata/annotations/rbg.workloads.x-k8s.io~1committed-skip-ordinals",value:$record}
   end)
]' ris-before-repair.json > membership-repair.json
kubectl patch ris selective-scaling-worker --type=json --patch-file=membership-repair.json
```

只有当已验证的期望目标是稠密的 `[0,1,...,replicas-1]`，且理解并批准更高序号实例退出时，才使用 `--arg record ''`。这会在 E 不存在时删除损坏注解，让普通调和恢复。绝不要把删除当作通用的稀疏记录修复手段。

如果前置条件失败，请重新读取对象并重新评估目标；不要移除保护条件或重放过期补丁。修复后控制器会立即恢复。请验证已提交成员关系、存活实例身份和发现地址，并确认 `InvalidCommittedOrdinals` condition 已清除。无关的 FailedScale condition 会保留。
