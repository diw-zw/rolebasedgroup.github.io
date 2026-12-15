---
title: "动态端口与组件发现"
---

## 为 hostNetwork 预留端口范围

`hostNetwork: true` 的 Pod 共用节点网络空间，多个实例监听固定端口时可能冲突。RBG 的端口分配器从配置范围分配值，注入到容器环境变量。应用仍必须使用该变量启动监听；分配器不会改写引擎内部配置。

Helm values 节选，使用当前 release 的完整配置进行升级：

```yaml
controller:
  features:
    portAllocator:
      enabled: true
      strategy: random
      startPort: 20000
      portRange: 1000
```

该示例范围为 20000–20999。应与平台管理员确认不与节点进程、NodePort、其他工作负载端口和防火墙规则冲突。端口耗尽和随机碰撞需要通过事件、Pending 状态及调度结果观察。

公共 Pod 模板 `spec` 节选：

```yaml
hostNetwork: true
dnsPolicy: ClusterFirstWithHostNet
```

## Leader 申请，Worker 引用

下面位于 `leaderWorkerPattern`，保留已有 `size`、公共模板和差异 patch：

```yaml
leaderTemplatePatch:
  metadata:
    annotations:
      rolebasedgroup.workloads.x-k8s.io/port-allocator: |
        {"allocations":[{"name":"dist-init","env":"DIST_INIT_PORT","scope":"PodScoped"}]}
workerTemplatePatch:
  metadata:
    annotations:
      rolebasedgroup.workloads.x-k8s.io/port-allocator: |
        {"references":[{"env":"DIST_INIT_PORT","from":"inference.leader.dist-init"}]}
```

所有成员的启动参数把固定的 29500 替换为：

```yaml
args:
  - --dist-init-addr
  - $(RBG_LWP_LEADER_ADDRESS):$(DIST_INIT_PORT)
```

此为参数节选，必须与完整模型、并行及成员参数组合。直接用 Kubernetes `args` 时使用 `$(VAR)`；如果通过 `sh -c`，则使用 shell 的 `${VAR}`。

`allocations.name` 是逻辑端口名，`env` 是变量名。`PodScoped` 为各 Pod 独立分配，`RoleScoped` 为同角色组件共享一个值。多 Pod 在同节点分别监听时应选择 `PodScoped`。

`references.from` 的格式是 `角色名.组件名.端口名`，但当前查找只在同一 RoleInstance 内进行，角色名段不参与查找，不能据此做跨角色引用。它先查目标组件第一个 Pod 的 PodScoped 端口，再回退到 RoleScoped 值。这个例子中所有 Worker 使用本实例 Leader 的初始化端口。

分配器在申请端口的 Pod 第一个容器中声明 `containerPort`，在 hostNetwork 下同时声明相同 `hostPort`，供调度器识别。保持引擎为第一个容器，核对实际 Pod 模板。其他未声明的节点进程仍可能占用端口；重建后应读取新值。

## 自定义组件同时发现地址和端口

`customComponentsPattern` 的一个消费者组件可以使用以下组件级注解。它假设同实例中存在 `leader` 组件，并申请了名为 `leader-grpc` 的端口：

```yaml
annotations:
  rolebasedgroup.workloads.x-k8s.io/component-discovery: |
    {
      "addressRefs": [{"env":"LEADER_ADDR","component":"leader","index":0}],
      "portRefs": [{"env":"LEADER_GRPC_PORT","component":"leader","portName":"leader-grpc","index":0}]
    }
```

`addressRefs` 注入目标 Pod 的完整域名；`index` 是组件内的成员索引，默认 0。`portRefs` 使用分配时的逻辑端口名，按成员索引查 PodScoped 端口，再回退到 RoleScoped。消费者需要主动把地址和端口传入自己的启动命令。

组件发现限定在同一实例内。域名可构造不代表目标已就绪；需要正确的组件 Service/DNS 身份、创建依赖和连接重试。跨角色发现仍使用[角色 Service 与拓扑文件](./pd-discovery.md)。

## 验证

对第 3 章的 `multi-engine` 使用相同动态端口配置后：

```bash
kubectl exec multi-engine-inference-0-0 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl exec multi-engine-inference-0-1 -c engine -- printenv DIST_INIT_PORT RBG_LWP_LEADER_ADDRESS
kubectl get pod multi-engine-inference-0-0 -o yaml
kubectl get roleinstance multi-engine-inference-0 -o yaml
kubectl get events --sort-by=.lastTimestamp
```

确认 Leader 和 Worker 引用同一初始化入口、Leader 实际监听分配值、Pod 端口声明与注入一致，并测试多个实例共用节点及成员重建。初始化端口的动态化不解决引擎 HTTP 端口等其他固定监听端口冲突；它们也需独立规划。

延伸阅读：[端口与发现实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/05-port-allocation-and-service-discovery.md)、[自定义组件](/zh-CN/docs/features/patterns)、[变量参考](/zh-CN/docs/reference/variables)。
