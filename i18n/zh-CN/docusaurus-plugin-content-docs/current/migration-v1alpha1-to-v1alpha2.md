---
id: migration-v1alpha1-to-v1alpha2
title: 从 v1alpha1 迁移到 v1alpha2
---

# 手动从 v1alpha1 迁移到 v1alpha2

本指南适用于 RBG `0.9.0`。在该版本中，`v1alpha1` 仍会继续提供服务，因此现有对象仍可
读写；每个 `v1alpha1` 请求都会返回 CRD 弃用警告，并且新的已弃用工作负载类型使用会被
拒绝。`v1alpha1` 将在 `0.10.0` 停止服务。

下文的存储版本重写适用于同时提供两个版本的四个 CRD：`RoleBasedGroup`、
`RoleBasedGroupSet`、`RoleBasedGroupScalingAdapter` 和 `ClusterEngineRuntimeProfile`。
`RoleBasedGroup` 与 `RoleBasedGroupSet` 使用转换 Webhook；另外两个使用 `None`
转换，且它们的 v1alpha1 与 v1alpha2 schema 完全相同。工作负载迁移还覆盖特殊的
v1alpha1 `InstanceSet` 角色选择器。对于其他 v1alpha1 kind，请使用 CRD 弃用警告
指出的替代对象，并在修改 manifest 或客户端前审查 v1alpha2 schema。

## 范围与责任

RBG 有意**不**提供可执行的迁移命令或脚本。迁移会改变运行中的工作负载，并可能重建
Pod，因此运维人员必须审查每个角色、选择发布顺序、在业务条件需要时暂停，并通过
组织的正常变更管理流程提交变更。

本文中的 Kubernetes 示例仅限于检查，或一次一个对象的显式对象写入。它们不是自动化
迁移。如果你的组织使用 GitOps、策略引擎或其他部署流程，请使用该流程，而不是这些
示例。

工作负载类型内容迁移必须使用 `v1alpha2` 表示和写入路径。在 `v1alpha1` 中，
`spec.roles[].workload` 是权威字段，转换会根据它重新创建兼容注解。不要通过
`v1alpha1` 执行仅修改注解的迁移编辑。

## 迁移内容

有两条相互独立的路径：

1. **API 编码（v1alpha1 到 v1alpha2）。** 通过 `v1alpha1` 创建且从未更新的对象，
   在 etcd 中可能仍编码为 `v1alpha1`。存储版本步骤会通过 `v1alpha2` endpoint
   重写它们，但不会改变对象内容。
2. **遗留工作负载选择器。** `Deployment`、`StatefulSet` 和 `LeaderWorkerSet` 角色
   受兼容门控约束，必须迁移到 `RoleInstanceSet`。v1alpha1 的 `InstanceSet`
   选择器不同：v0.7.0 及之后的控制器没有 InstanceSet 调和器，因此无论兼容模式
   如何，这类角色都不会被调和。准入仍像其他已弃用类型一样对其进行门控，所以在任一
   模式下，新的 InstanceSet 使用都会被拒绝。

完成其中一条路径并不意味着另一条已完成。升级到 `0.9.0` 之后之前，请同时检查两者。

## 前置条件

- 将 RBG 控制器升级到 `0.9.0` 或更高版本，并确认控制器、转换 Webhook 和准入
  Webhook 健康。
- 确认待迁移角色当前 Ready，且没有无关发布正在进行。`InstanceSet` 角色是例外：
  自 v0.7.0 起它就没有被调和过，其不受支持的工作负载类型会使整个 RoleBasedGroup
  无法通过 preflight 调和。
- 在提交每个有状态角色的迁移之前，完成其 discovery ConfigMap 前置条件。legacy
  模式选择器已随 KEP-576 移除；参见
  [Discovery ConfigMap 前置条件](#discovery-configmap-prerequisite)。
- 与自动伸缩、流量管理、调度，以及任何可能在迁移期间改变角色的业务流程协调。
- 在变更窗口内冻结对该对象的外部写入。
- 编辑前保存当前对象并记录其 revision。

迁移窗口内，`controller.deprecatedWorkloadTypes.enabled` 默认为 `true`。现有
`Deployment`、`StatefulSet` 和 `LeaderWorkerSet` 角色继续调和，新使用会被拒绝。
RBAC、watch 和孤儿清理保持活跃，运维人员可以迁移角色并移除旧工作负载。只有在
清单为空、调和已完成且旧 RBG 所有的工作负载消失之后，才将该值设为 `false`。

兼容性按类型精确匹配。现有角色保留自己的已弃用工作负载类型；重命名角色、新增
角色，或将角色从一种已弃用类型切换到另一种，都是新的使用，会被拒绝。请将角色迁移
到 `RoleInstanceSet`。v1alpha1 schema 还会将缺失的 `spec.roles[].workload` 默认为
`apps/v1 StatefulSet`，因此一个看起来没有指定 workload 的新 v1alpha1 角色，实际
仍是新的 StatefulSet 使用。

## 1. 盘点受影响角色

运行能处理两种 API 形状的清单命令。该命令必须成功退出；只有在这种情况下，空输出
才表示没有角色仍选择遗留工作负载：

```bash
inventory="$(kubectl get rbg,rbgs -A -o json)" &&
printf '%s' "$inventory" | jq -r '.items[] | . as $o
  | (.spec.roles // .spec.groupTemplate.spec.roles // .spec.template.roles // [])[]
  | (if .workload.kind then "\(.workload.apiVersion)/\(.workload.kind)"
     else ((.annotations // {})["rbg.workloads.x-k8s.io/role-workload-type"] // "")
     end) as $wt
  | select($wt != "" and $wt != "workloads.x-k8s.io/v1alpha2/RoleInstanceSet")
  | "\($o.kind) \($o.metadata.namespace)/\($o.metadata.name) role=\(.name) \($wt)"'
```

该命令会列出所有选择器不是 v1alpha2 默认值的角色，包括未知或拼写错误的值。对任何
不匹配下表一行的值，都应视为未知选择器，即使命令会像已知类型一样打印它。

`kubectl get rbg,rbgs` 返回首选的 `v1alpha2` 表示，因此该命令通常读取
`rbg.workloads.x-k8s.io/role-workload-type`。`workload` 字段和
`spec.template.roles` 回退只对显式固定为 `v1alpha1` 的输出生效。角色位置如下：

- `RoleBasedGroup`：`spec.roles`
- `RoleBasedGroupSet`：`spec.groupTemplate.spec.roles`

按以下方式解读清单：

| 工作负载选择器 | 含义 | 动作 |
| --- | --- | --- |
| 缺失或 `workloads.x-k8s.io/v1alpha2/RoleInstanceSet` | 角色使用 v1alpha2 默认值。 | 无需迁移工作负载。 |
| `apps/v1/Deployment` | 角色仍依赖 Deployment。 | 迁移到 `RoleInstanceSet`。 |
| `apps/v1/StatefulSet` | 角色仍依赖 StatefulSet。 | 迁移到 `RoleInstanceSet`。 |
| `leaderworkerset.x-k8s.io/v1/LeaderWorkerSet` | 角色仍依赖 LeaderWorkerSet。 | 迁移到 `RoleInstanceSet`。 |
| `workloads.x-k8s.io/v1alpha1/InstanceSet` | 自 v0.7.0 起选择器未被调和，并阻塞整个 RBG。 | 迁移到 `RoleInstanceSet`；随后手动删除旧 InstanceSet。 |
| 第一个字符后没有 `/` 的值，例如 `RoleInstanceSet` 或 `StatefulSet` | 不是 `apiVersion/kind` 选择器。无论其名称为何，控制器都会回退到 `RoleInstanceSet`，因此角色以 `RoleInstanceSet` 运行。准入会在新角色和值发生变化的角色上拒绝它；已存储该值的角色仍可写。 | 与对象 owner 一起审查。设置 `workloads.x-k8s.io/v1alpha2/RoleInstanceSet` 或移除注解；两者都保持角色实际运行方式。 |
| 其他任何值 | 没有调和器支持它，因此会阻塞整个 RBG。准入会在新角色和值发生变化的角色上拒绝它；已存储该值的角色仍可写。 | 停止并与对象 owner 一起审查；不要猜测。 |

清单是影响报告，不是发布决策。运维人员决定先迁移哪个角色以及何时暂停。

## 2. 一次迁移一个角色

### Discovery ConfigMap 前置条件 {#discovery-configmap-prerequisite}

Discovery ConfigMap 是控制器创建并挂载到有状态角色 Pod 中的 Pod 发现信息
（`config.yaml`）。自 v0.7.0 起，控制器为每个 RoleBasedGroup 维护一个 ConfigMap，
并以该 RBG 命名。legacy 的 `discovery-config-mode` 选择器已随 KEP-576 移除：
控制器现在为每个带状态角色的 RBG 维护 `<rbg>`。之前固定为 `legacy` 的现有 RBG 会在
下一次调和时得到 `<rbg>`；Pod 模板不变，因为 v0.7.0 及之后已经挂载 `<rbg>`。

序列化内容由注解 `rbg.workloads.x-k8s.io/discovery-config-version` 选择：

| 注解值 | ConfigMap 内容 |
| --- | --- |
| 缺失或 `v1alpha1` | 历史上的完整逐实例枚举 |
| `v1` | KEP-576 的紧凑格式 |

Mutating Webhook 会将新 RBG 默认为 `v1`；没有该注解的现有 RBG 保留 `v1alpha1`。
若要在创建时选择退出，请将注解设为 `v1alpha1`。仍包含已弃用有状态角色
（StatefulSet、LeaderWorkerSet 或 InstanceSet）的新 RBG 和 RoleBasedGroupSet 模板
默认为 `v1alpha1`，因为紧凑格式只支持 RoleInstanceSet；准入也会对这样的 RBG 拒绝
`v1`。如果在绕过准入的情况下写入了带 `v1` 和已弃用有状态角色的对象，控制器会继续
发布 v1alpha1 内容。重建对象但省略该注解的更新会保留已存储版本；如需回滚，请显式
设置 `v1alpha1`。

对于 RoleBasedGroupSet，请将注解放在 `spec.groupTemplate.annotations`：子 RBG 会
继承它，直接编辑子注解会被覆盖，省略该 key 的模板更新会保留已存储版本。显式将模板
注解设为 `v1alpha1` 可将 set 及其子对象回滚。

只有当序列化枚举仍能放入 API Server 1 MiB ConfigMap 限制时，才允许将注解回滚到
`v1alpha1`。控制器会在写入前拒绝过大的回滚，保留当前紧凑内容，并且只有在每个有状态
角色的目标序号仍处于保留内容内且内容其他部分不变时，才继续调和角色。请缩小拓扑使
重试可以放下，或继续使用 `v1`；与回滚同时提交的其他变更必须先回退。

迁移有状态角色之前，确认 RBG 级 ConfigMap 存在：

```bash
kubectl get configmap RBG_NAME -n NAMESPACE
```

仅修改注解也会触发调和：RBG 控制器会 watch discovery-config-version 注解。该前置
条件不适用于第 3 步中切换为 `Stateless` 的 Deployment 角色：无状态角色不会挂载该
ConfigMap。

### 迁移步骤

#### Deployment、StatefulSet 和 LeaderWorkerSet 角色

完成上述前置条件后，逐个迁移每个 `Deployment`、`StatefulSet` 或 `LeaderWorkerSet`
角色：

1. 保存当前 `v1alpha2` 表示，用于审计和审查：

   ```bash
   kubectl get rolebasedgroups.v1alpha2.workloads.x-k8s.io RBG_NAME -o yaml > RBG_NAME.pre-migration.yaml
   ```

2. 在 RoleBasedGroup 的命名空间中，识别当前下游工作负载所有的 Pod。工作负载 Kind
   变化时，它们会被重建：

   ```bash
   kubectl get pods -n NAMESPACE \
     -l rbg.workloads.x-k8s.io/group-name=RBG_NAME,rbg.workloads.x-k8s.io/role-name=ROLE_NAME \
     -o wide
   ```

3. 审查角色现有 Pattern：
   - Deployment 和 StatefulSet 角色使用 `standalonePattern`，LeaderWorkerSet 角色
     使用 `leaderWorkerPattern`；迁移后保持不变。
   - 保留现有模板来源、replicas、size、patch、发布策略和重启策略配置。
   - 缺少 Pattern，或 Pattern 没有可解析模板来源，是既有的对象健康问题。请停止，
     并通过单独变更修复或移除该角色。
   - 如果现有 Pattern 与旧工作负载类型冲突，请停止并与工作负载 owner 一起设计变更。
     不要仅为让对象通过校验而移除工作负载选择器。
   - 决定 RoleInstanceSet 的实例 pattern。迁移后没有
     `rbg.workloads.x-k8s.io/role-instance-pattern` 注解的角色默认为 `Stateful`。
     如果角色来自 Deployment 且不需要实例级身份——没有稳定序号名、没有排除序号、
     没有有状态成员关系——请将该角色注解设为 `Stateless`。无状态组织方式与
     Deployment 语义匹配，并且不会挂载 discovery ConfigMap。该值区分大小写：
     `Stateless` 或 `Stateful`。

4. 只编辑 `v1alpha2` 表示中的选定角色：
   - 从该角色注解中移除 `rbg.workloads.x-k8s.io/role-workload-type`。
   - 其他所有角色的注解和规格保持不变。
   - 保留正确的 Pattern。
   - 对于冗余的 `RoleInstanceSet` 注解，只移除注解，Pattern 保持不变。

5. 通过正常部署流程提交这个单角色 `v1alpha2` 变更。如果事实源仍是 v1alpha1
   manifest，请先审查并将其转换为 v1alpha2。不要在一次变更中批量处理多个角色。

6. 观察替代对象：
   - 控制器创建 `RoleInstanceSet`，并将旧 Deployment、StatefulSet 或
     LeaderWorkerSet 视为孤儿，在同一次调和中删除。即使创建替代对象失败，删除也会
     发生。
   - 在 `RoleInstanceSet` Ready 之前，该角色以零 Pod 运行。没有重叠或扩容期。
   - 如果新 Pod 一直处于 `ContainerCreating`，并出现
     `configmap "RBG_NAME" not found`，说明未完成上述 discovery ConfigMap 前置
     条件。请先完成它，再重试迁移。
   - 该角色的所有 Pod 都会重建。

7. 继续之前验证角色：

   ```bash
   kubectl get rolebasedgroup RBG_NAME -n NAMESPACE -o wide
   kubectl describe rolebasedgroup RBG_NAME -n NAMESPACE
   kubectl get events -n NAMESPACE --field-selector involvedObject.name=RBG_NAME
   ```

   确认旧工作负载已消失，而不只是替代对象 Ready。同时检查 Pod 以及对该服务重要的
   流量、readiness、缓存预热或业务健康信号。

8. 只要业务条件需要，就停止、暂停或调整发布。不要仅因为对象可写而继续处理下一个
   角色。

#### v1alpha1 InstanceSet 角色

v0.6.0 及更早版本没有 `RoleInstanceSet`（v0.7.0 引入）：从这些版本升级的集群必须
先升级到 `0.9.0`，再迁移。

v1alpha1 `InstanceSet` 选择器在任一兼容模式下都不会被调和：自 v0.7.0 起它就没有
调和器；不受支持的工作负载类型会使整个 RoleBasedGroup 的 preflight 调和失败，而
不是把失败隔离在一个角色内。

兼容开关仍像其他已弃用类型一样对它的准入进行门控。当值为 `true` 时，现有
InstanceSet 角色仍可写，但新使用会被拒绝，包括把保存的 InstanceSet 选择器恢复到
已迁移角色中；这样的选择器本来也不会被调和，因此不要围绕它制定恢复方案。当值为
`false` 时，任何角色仍包含 InstanceSet 选择器的 create 或 update 都会被拒绝。

将角色迁移到 `RoleInstanceSet`。孤儿清理不覆盖 InstanceSet：替代
`RoleInstanceSet` Ready 后，旧 InstanceSet 及其 Pod 会与替代对象并存，直到旧对象被
显式删除。请与工作负载 owner 一起审查该删除，并将其纳入恢复计划。

### RoleBasedGroupSet 发布顺序

`RoleBasedGroupSet` 不是独立的逐子对象分阶段机制。其控制器会比较生成的子对象与
`groupTemplate`，并将模板角色复制回子对象。当 set 模板仍带遗留工作负载类型时，迁移
某个子对象是不稳定的：

- 如果 set 控制器更新已迁移的子对象，恢复遗留角色就是新的已弃用使用，准入保护会
  拒绝它。
- 如果 set 控制器从未迁移模板删除并重建子对象，重建的子对象会通过 set 子对象的
  create-time 豁免继承遗留类型，该角色必须再次迁移。

先迁移 set 模板。每个子对象都会在同一次调和中删除旧工作负载，因此该传播变更会同时
让所有子对象的该角色进入零 Pod 状态。请将其计划为该角色在整个 set 上的完整中断，
而不是分阶段发布。迁移前，按上文 Discovery ConfigMap 前置条件在模板上设置
discovery-config-version 注解。如果必须逐子对象分阶段，请使用经过明确审查的方案，
协调或将该子对象与 set 调和隔离。不要假设父模板不变时，某个子对象可以被永久迁移。

## 3. 以 v1alpha2 存储编码重写对象

只有在每个识别出的遗留工作负载选择器都已迁移、验证 Ready 并清理后，才开始这条
路径。

重写适用于同时提供两个版本的四个 CRD：`rolebasedgroups`、`rolebasedgroupsets`、
`rolebasedgroupscalingadapters` 和 `clusterengineruntimeprofiles`。前两个使用转换
Webhook。后两个使用 `None` 转换，且 v1alpha1 与 v1alpha2 schema 相同，因此 API
Server 只重写 `apiVersion` 字段，同样适用读取并写回的流程。

首先检查哪些 CRD 仍记录 `v1alpha1`。首次安装于 v0.7.0 或更高版本的集群从未将这些
kind 存储为 v1alpha1，它们的条目已经是 `[v1alpha2]`，以下步骤对它们是 no-op：

```bash
kubectl get customresourcedefinition \
  rolebasedgroups.workloads.x-k8s.io \
  rolebasedgroupsets.workloads.x-k8s.io \
  rolebasedgroupscalingadapters.workloads.x-k8s.io \
  clusterengineruntimeprofiles.workloads.x-k8s.io \
  -o custom-columns=CRD:.metadata.name,STORED_VERSIONS:.status.storedVersions
```

对每个仍列出 `v1alpha1` 的 CRD，重写该 kind 的**每个**对象。API 无法报告对象在
etcd 中的编码，因此不能选择哪些对象仍需重写；跳过一个对象会使它在 `0.10.0` 移除
v1alpha1 后不可读：

1. 通过 `v1alpha2` endpoint 读取对象（CR，不是 CRD）。
2. 保存并审查返回对象。
3. 通过 `v1alpha2` endpoint 写回同一对象。使用当前 resourceVersion 的普通更新即可；
   spec 和 status 不应改变。
4. 确认写入成功，然后继续下一个对象。

一个显式、非批量的 Kubernetes 流程如下：

```bash
kubectl get rolebasedgroups.v1alpha2.workloads.x-k8s.io RBG_NAME -n NAMESPACE -o yaml > RBG_NAME.storage-rewrite.yaml
# 审查 RBG_NAME.storage-rewrite.yaml 后写回：
kubectl replace -f RBG_NAME.storage-rewrite.yaml
```

对 RoleBasedGroupSet、RoleBasedGroupScalingAdapter 和 ClusterEngineRuntimeProfile 使用
等价的完整限定 `v1alpha2` 资源；最后一个是 cluster-scoped，因此命令不带 namespace。
如果写入因对象变化而冲突，请获取新副本、审查并决定是否重试。

不要让对象在 `v1alpha1` 中往返：该路径可能重新引入
`role-workload-type` 兼容注解，并在后续检查中产生噪音。

每个对象重写后，请从迁移清单独立确认重写集合是完整的。`status.storedVersions` 是
CRD 级历史记录，不是逐对象清单；对象重写后它也不会自动丢弃 `v1alpha1`。重复写入
对象不能移除列表中的旧条目。

每个对象重写后，使用 `kubectl patch --subresource=status` 将每个 CRD 的
`status.storedVersions` 替换为 `["v1alpha2"]`（要求 kubectl 1.24 或更高版本）。
重写对象不会移除列表中的 `v1alpha1`：它是 CRD 级历史记录，必须手动替换：

```bash
kubectl patch customresourcedefinition rolebasedgroups.workloads.x-k8s.io \
  --subresource=status --type=merge \
  -p '{"status":{"storedVersions":["v1alpha2"]}}'

kubectl patch customresourcedefinition rolebasedgroupsets.workloads.x-k8s.io \
  --subresource=status --type=merge \
  -p '{"status":{"storedVersions":["v1alpha2"]}}'

kubectl patch customresourcedefinition rolebasedgroupscalingadapters.workloads.x-k8s.io \
  --subresource=status --type=merge \
  -p '{"status":{"storedVersions":["v1alpha2"]}}'

kubectl patch customresourcedefinition clusterengineruntimeprofiles.workloads.x-k8s.io \
  --subresource=status --type=merge \
  -p '{"status":{"storedVersions":["v1alpha2"]}}'
```

然后验证这四个双版本 CRD：

```bash
kubectl get customresourcedefinition \
  rolebasedgroups.workloads.x-k8s.io \
  rolebasedgroupsets.workloads.x-k8s.io \
  rolebasedgroupscalingadapters.workloads.x-k8s.io \
  clusterengineruntimeprofiles.workloads.x-k8s.io \
  -o custom-columns=CRD:.metadata.name,STORED_VERSIONS:.status.storedVersions
```

每个值必须只包含 `v1alpha2`。如果在 status 更新前仍有 `v1alpha1`，不要从该列表推断
哪些对象还是旧的；请先重新确认重写清单。在仍有对象编码为 `v1alpha1` 时，永远不要
移除历史条目。

## 4. 完成迁移窗口

1. 重复角色清单。它必须成功运行且无输出。
2. 确认调和完成，且没有 RBG 所有的 Deployment、StatefulSet 或 LeaderWorkerSet
   残留。确认每个旧 v1alpha1 `InstanceSet` 也已删除。
3. 根据重写记录确认，CRD 曾列出 `v1alpha1` 的每个 kind 的每个对象都已重写；API 无法
   报告对象编码，因此完整性来自记录，而不是稍后的读取。然后按上文更新并验证四个
   `status.storedVersions`。
4. 设置 `controller.deprecatedWorkloadTypes.enabled=false`，然后验证控制器保持健康，
   且普通 v1alpha2 更新没有被弃用门控拒绝。
5. 将 manifest、客户端和自动化迁移到 `v1alpha2`。
6. 只有在与业务 owner 约定的恢复窗口过后，才退役保存的迁移材料。

## 风险与失败模式

- **Pod 重建**：修改工作负载 Kind 对选定角色是破坏性的。迁移期间该角色的所有 Pod
  都可能被重建。
- **切换期间零容量**：创建 `RoleInstanceSet` 的同一次调和会删除旧工作负载，即使
  创建失败也会删除。替代对象 Ready 前，该角色零 Pod；没有扩容或重叠期。
- **部分就绪**：一次只迁移一个角色。不要自动化整套角色。
- **业务状态**：仅 Ready 可能不够。数据库、缓存、会话状态、流量排空和调度行为必须
  由服务 owner 审查。
- **旧工作负载残留**：兼容启用时，孤儿清理会在角色迁移到 `RoleInstanceSet` 后删除
  旧 Deployment、StatefulSet 或 LeaderWorkerSet。最终截止前验证清理完成。除非控制器
  无法删除，否则不要手动删除。
- **InstanceSet 残留**：孤儿清理不会移除旧 v1alpha1 InstanceSet。其 Pod 会继续运行，
  直到替代对象 Ready 后运维人员删除旧对象。
- **存储幽灵**：`status.storedVersions` 记录曾使用过的存储版本。从该列表移除
  `v1alpha1` 前，请确认对象重写完整；如果移除 API 版本时仍有旧编码对象，它们可能
  变得不可读。
- **静默类型回退**：删除工作负载类型注解而未完成内容迁移，会将角色变为
  `RoleInstanceSet`。只有在审查 Pattern 和业务影响后才做该变更。
- **Set 级传播**：更新 RoleBasedGroupSet 模板可能迁移所有生成子对象，其旧工作负载会
  在同一次调和中删除。请将其视为该角色在整个 set 上的完整中断，而不是无限期保留
  某个子对象的手段。
