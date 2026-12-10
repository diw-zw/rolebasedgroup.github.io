---
id: variables
title: 标签、注解与环境变量
---

# 标签、注解与环境变量

## 标签

### 组级标签

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/group-name` | 资源所属 RoleBasedGroup 的名称。 |
| `rbg.workloads.x-k8s.io/managed` | 在 RBG 管理的 Pod（由 RoleInstance/Warmup 创建或由 `kubectl rbg migrate pod-labels` 回填）上设为 `"true"`，用于 Pod 缓存准入。 |
| `rbg.workloads.x-k8s.io/group-uid` | RoleBasedGroup 命名空间与名称的哈希，用于独占拓扑亲和。它不是 Kubernetes 对象 UID。 |
| `rbg.workloads.x-k8s.io/group-revision` | RoleBasedGroup 的 revision 哈希，用于判断 RBG 对象是否变化。 |
| `rbg.workloads.x-k8s.io/group-unique-hash` | 旧版独占拓扑选择器键。常量与用户提供的标签保留；新规则使用 `group-uid`。 |

### 角色级标签

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/role-name` | 资源所属角色的名称。 |
| `rbg.workloads.x-k8s.io/role-type` | 角色模板类型。 |
| `rbg.workloads.x-k8s.io/role-revision-<role-name>` | 具体角色的 revision 哈希，用于判断该角色是否变化。 |

### RoleInstance 级标签

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/role-instance-id` | RoleInstance 及其 Pod 的唯一 ID。 |
| `rbg.workloads.x-k8s.io/role-instance-name` | RoleInstance 的名称。 |
| `rbg.workloads.x-k8s.io/role-instance-index` | RoleInstance 在角色中的索引（用于有序场景）。 |
| `rbg.workloads.x-k8s.io/role-instance-owner` | 拥有者 RoleInstanceSet 名称；作为 RoleInstanceSet 的选择器。 |
| `rbg.workloads.x-k8s.io/role-instance-delete` | 标记 RoleInstance 需要指定删除。 |
| `rbg.workloads.x-k8s.io/role-instance-lifecycle-state` | RoleInstance 当前生命周期状态。 |

### 组件级标签

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/component-name` | 组件名（例如 leader/worker/coordinator）。 |
| `rbg.workloads.x-k8s.io/component-id` | 组件实例在 Instance 内的索引。 |
| `rbg.workloads.x-k8s.io/component-size` | 组件副本数。 |
| `rbg.workloads.x-k8s.io/component-index` | 组件实例索引。 |

### PodGroup 标签（Gang 调度）

| 键 | 说明 |
|-----|-------------|
| `scheduling.x-k8s.io/pod-group` | PodGroup 名称，由上游 scheduler-plugins coscheduling 读取。 |
| `pod-group.scheduling.sigs.k8s.io/name` | PodGroup 名称，由 Koordinator（含 ACK）读取。 |

两个键都会设置在每个 gang 调度的 Pod 上，使同一 RoleBasedGroup 可在任一调度器上工作。

## 注解

### 组级注解

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/group-exclusive-topology` | 声明独占调度的拓扑域（例如 `kubernetes.io/hostname`）。 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling` | 设为 `"true"` 为 RoleBasedGroup 启用 gang 调度。 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-timeout` | scheduler-plugins gang 调度的超时时间（秒，默认 60）。 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-queue` | Volcano gang 调度的队列名。 |
| `rbg.workloads.x-k8s.io/group-gang-scheduling-volcano-priority` | Volcano gang 调度的 PriorityClassName。 |

### 角色级注解

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/role-size` | 角色的 size（由控制器管理）。 |
| `rbg.workloads.x-k8s.io/role-disable-exclusive` | 设为 `"true"` 跳过该角色的独占拓扑亲和注入。 |
| `rbg.workloads.x-k8s.io/excluded-ordinals` | 可选的有状态 RIS 缩容引用：缩容时优先这些序号，扩容时跳过。[用法与范围](/docs/features/selective-scale-down)。 |
| `rbg.workloads.x-k8s.io/role-workload-type` | 已废弃的工作负载类型兼容注解。0.9.0 起新增使用会被拒绝；请参照 [v1alpha1 迁移指南](/docs/migration-v1alpha1-to-v1alpha2) 人工核查并迁移。 |

### RoleInstanceSet 内部注解

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/committed-skip-ordinals` | 控制器管理的跳过记录，与副本数一起提交。直接编辑或删除会立即改变期望成员关系，且不会自动恢复。 |

### RoleInstance 级注解

| 键 | 说明 |
|-----|-------------|
| `rbg.workloads.x-k8s.io/role-instance-pattern` | 标识 RoleInstance 的组织形态（Stateful/Stateless）。 |
| `rbg.workloads.x-k8s.io/role-instance-gang-scheduling` | 在 RoleInstance 级启用 gang 调度感知行为。 |
| `rbg.workloads.x-k8s.io/role-instance-lifecycle-timestamp` | 标识 RoleInstance 最近一次生命周期状态变更的时间戳。 |
| `rbg.workloads.x-k8s.io/inplace-update-state` | 标识原地更新状态。 |
| `rbg.workloads.x-k8s.io/inplace-update-grace` | 标识原地更新宽限期配置。 |

## 环境变量

| 键 | 说明 |
|-----|-------------|
| `RBG_GROUP_NAME` | RoleBasedGroup 名称。 |
| `RBG_ROLE_NAME` | 角色名称。 |
| `RBG_ROLE_INDEX` | Pod 在角色内的索引或身份。 |
| `RBG_ROLE_INSTANCE_NAME` | RoleInstance 名称。 |
| `RBG_COMPONENT_NAME` | RoleInstance 内的组件名（例如 leader、worker、coordinator）。 |
| `RBG_COMPONENT_INDEX` | 组件实例在 RoleInstance 内的索引。 |
| `RBG_LWP_LEADER_ADDRESS` | leader-worker 形态工作负载的 leader 网络地址。 |
| `RBG_LWP_WORKER_INDEX` | 组件在 Instance 内的索引。 |
| `RBG_LWP_GROUP_SIZE` | Instance 内组件总数。 |
