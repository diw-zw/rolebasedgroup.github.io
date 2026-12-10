---
id: patterns
title: 工作负载形态
---

v1alpha2 中，RoleBasedGroup 支持三种工作负载形态，适配不同部署场景。每种形态决定每个角色实例的 Pod 组织方式。

## 形态类型

| 形态 | 说明 | 适用场景 |
|---------|-------------|----------|
| `standalonePattern` | 每个实例单个 Pod | 简单服务、独立 Pod |
| `leaderWorkerPattern` | 每个实例 Leader + Workers | 张量并行、多节点推理 |
| `customComponentsPattern` | 异构 Pod 组 | 分离式推理、自定义 Pod 组合 |

## standalonePattern

最简单的形态，每个实例就是一个 Pod。适合：
- 简单微服务
- 无状态应用
- 单节点推理

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: nginx-cluster
spec:
  roles:
    - name: frontend
      replicas: 3
      standalonePattern:
        template:
          spec:
            containers:
              - name: nginx
                image: nginx:latest
                ports:
                  - containerPort: 80
```

### 特性

- 每个副本恰好创建一个 Pod
- Pod 由角色拥有的 RoleInstanceSet 管理
- 配置后支持原地更新

## leaderWorkerPattern

创建分组实例，每个实例包含一个 leader Pod 和多个 worker Pod。适合：
- 张量并行的 LLM 推理
- 需要 Pod 协同的多 GPU 工作负载
- Leader-worker 分布式系统

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: lws-pattern-demo
spec:
  roles:
    - name: prefill
      replicas: 2
      leaderWorkerPattern:
        size: 4    # 1 leader + 3 workers = 每实例 4 Pod
        template:
          metadata:
            labels:
              app: inference
          spec:
            containers:
              - name: nginx
                image: inference-engine:latest
                ports:
                  - containerPort: 8080
        # 仅应用于 leader Pod 的补丁
        leaderTemplatePatch:
          metadata:
            labels:
              role: leader
          spec:
            containers:
              - name: nginx
                env:
                  - name: ROLE
                    value: leader
        # 仅应用于 worker Pod 的补丁
        workerTemplatePatch:
          metadata:
            labels:
              role: worker
          spec:
            containers:
              - name: nginx
                env:
                  - name: ROLE
                    value: worker
```

### 关键字段

| 字段 | 说明 |
|-------|-------------|
| `size` | 每实例 Pod 总数（1 leader + size-1 workers） |
| `template` | 所有 Pod 的基础模板 |
| `leaderTemplatePatch` | 仅应用于 leader Pod 的补丁 |
| `workerTemplatePatch` | 仅应用于 worker Pod 的补丁 |
| `templateRef` | 引用 roleTemplate（可选） |

### 使用场景：张量并行

TP=4 的 LLM 推理：

```yaml
leaderWorkerPattern:
  size: 4  # 4 个 GPU 分布在 4 个 Pod
  template:
    spec:
      containers:
        - name: sglang
          image: sglang:latest
          resources:
            limits:
              nvidia.com/gpu: "1"
```

每个实例创建 4 个 Pod、各带 1 个 GPU，通过通信实现张量并行推理。

## customComponentsPattern

创建包含多种异构 Pod 类型（组件）的实例。每个组件可以：
- 不同的 Pod 模板
- 不同的副本数（size）
- 不同的资源需求

适合：
- 分离式推理（router/leader/worker 在同一实例中）
- 异构多节点部署
- 自定义 Pod 组合

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: custom-components-demo
spec:
  roles:
    - name: engine
      replicas: 3
      rolloutStrategy:
        type: RollingUpdate
        rollingUpdate:
          type: InPlaceIfPossible
      customComponentsPattern:
        components:
          - name: prefill-router
            size: 1
            template:
              spec:
                containers:
                  - name: router
                    image: prefill-router:latest
                    resources:
                      requests:
                        cpu: "2"
                        memory: "8Gi"

          - name: prefill-leader
            size: 1
            template:
              spec:
                containers:
                  - name: leader
                    image: prefill-leader:latest
                    resources:
                      requests:
                        cpu: "4"
                        memory: "32Gi"
                        nvidia.com/gpu: "1"

          - name: prefill-worker
            size: 2
            template:
              spec:
                containers:
                  - name: worker
                    image: prefill-worker:latest
                    resources:
                      requests:
                        cpu: "2"
                        memory: "16Gi"
                        nvidia.com/gpu: "1"
```

### customComponentsPattern 字段

| 字段 | 说明 |
|-------|-------------|
| `components` | 组件定义列表 |
| `components[].name` | 组件标识 |
| `components[].size` | 该组件的 Pod 数量 |
| `components[].serviceName` | 管理该组件 Pod 的 Service 名称 |
| `components[].labels` | 合并进该组件每个 Pod 的额外标签 |
| `components[].annotations` | 控制器指令注解（component-depends-on、component-discovery 等） |
| `components[].template` | 该组件的 Pod 模板 |

#### `components[].labels` / `components[].annotations`

每个组件的 `labels` 和 `annotations` 字段会在创建时合并进该组件创建的每个 Pod。它们优先于 `template.metadata` 中已有的标签/注解。

**控制器指令注解**——如 `component-depends-on`、`component-discovery`、`port-allocator`——应写在这里而非 `template.metadata.annotations` 中。这样 Pod 模板保持干净，也便于控制器级处理。

---

### 组件生命周期顺序（component-depends-on）

部署多组件角色（如 Router → Leader → Worker）时，默认的并行创建/删除可能导致启动失败：依赖未就绪时组件可能崩溃。

组件级注解 **`rolebasedgroup.workloads.x-k8s.io/component-depends-on`** 通过显式顺序约束解决这一问题。

#### 注解 Schema

```json
{
  "startAfter": ["component-name-1", "component-name-2"],
  "deleteAfter": ["component-name-1"]
}
```

| 字段 | 说明 |
|-------|-------------|
| `startAfter` | 这些组件必须满足 `ReadyReplicas >= Size` 后，本组件才启动 |
| `deleteAfter` | 这些组件必须被完全删除后，本组件才移除 |

#### 启动顺序

`startAfter` 列出的组件在其 `RoleInstance.Status.ComponentStatuses` 条目满足以下条件时视为就绪：

```text
ReadyReplicas >= Size  &&  Size > 0
```

没有 `startAfter` 约束的组件立即并行启动。

#### 删除顺序

删除门来自两个来源（取并集）：
1. **`startAfter` 的反向**：如果组件 X 在 Y 之后启动，则 Y 只在 X 消失后才删除。
2. **显式 `deleteAfter`**：被注解的组件等待所列组件被完全删除。

#### 示例：层级式组件启动

```yaml
customComponentsPattern:
  components:
    # Leader 与 Worker 并行启动（无 startAfter）
    - name: leader
      size: 1
      annotations:
        rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
          {"deleteAfter": ["router"]}
      template: ...

    - name: worker
      size: 2
      annotations:
        rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
          {"deleteAfter": ["router"]}
      template: ...

    # Router 只在 Leader 与 Worker Ready 后启动
    - name: router
      size: 1
      annotations:
        rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
          {"startAfter": ["leader", "worker"]}
      template: ...
```

**启动顺序**：leader/worker（并行）→ router
**删除顺序**：router 先删 → leader/worker（并行）

*该注解只在 `CustomComponentsPattern` 角色中有意义，在 `StandalonePattern` 和 `LeaderWorkerPattern` 上会被忽略。*

#### 环检测

如果依赖图出现环，控制器会记录错误并回退到默认并行模式，避免死锁。

#### 就绪探针建议

使用 `startAfter` 时，请在被依赖组件的 Pod spec 上定义正确的 `readinessProbe`，确保应用真正开始服务后，依赖方才启动。

---

### 角色内服务发现（component-discovery）

多组件角色中，Pod 往往需要在启动时发现彼此的网络地址和端口值。可选注解 **`rolebasedgroup.workloads.x-k8s.io/component-discovery`** 会将这些值注入为环境变量。

#### 发现注解 Schema

```json
{
  "addressRefs": [
    {
      "env": "LEADER_ADDR",
      "component": "leader",
      "index": 0
    }
  ],
  "portRefs": [
    {
      "env": "LEADER_GRPC_PORT",
      "component": "leader",
      "portName": "leader-grpc"
    }
  ]
}
```

| 字段 | 说明 |
|-------|-------------|
| `addressRefs[].env` | 要注入的环境变量名 |
| `addressRefs[].component` | 同一角色内的目标组件名 |
| `addressRefs[].index` | 从 0 开始的 Pod 序号（默认 0） |
| `portRefs[].env` | 要注入的环境变量名 |
| `portRefs[].component` | 同一角色内的目标组件名 |
| `portRefs[].portName` | 端口分配注解中定义的逻辑端口名 |
| `portRefs[].index` | PodScoped 端口的 Pod 序号（默认 0） |

#### 地址解析

Pod 地址解析为确定性的 FQDN：

```text
<rbg-name>-<role-name>-<instance-index>-<comp-name>-<pod-index>.<headless-svc>.<ns>.svc.cluster.local
```

该 FQDN 在 Pod 创建时计算，无需任何查询，兼容 Kubernetes headless service DNS。

#### 示例：Worker 发现 Leader

```yaml
- name: worker
  size: 2
  annotations:
    rolebasedgroup.workloads.x-k8s.io/component-discovery: |
      {
        "addressRefs": [
          {"env": "LEADER_ADDR", "component": "leader", "index": 0}
        ],
        "portRefs": [
          {"env": "LEADER_GRPC_PORT", "component": "leader", "portName": "leader-grpc"}
        ]
      }
  template: ...
```

该 worker Pod 启动时，会带有注入的 `LEADER_ADDR` 和 `LEADER_GRPC_PORT` 环境变量，指向 leader 组件的第一个 Pod。

*该注解由 Pod 调和器在端口分配之后、写入最终 Pod spec 之前处理。*

---

### 使用场景：带顺序与发现的分离式推理

一个使用两种新注解、采用 Router/Leader/Worker 拓扑的 Prefill 角色：

```yaml
roles:
  - name: prefill
    replicas: 2
    customComponentsPattern:
      components:
        - name: leader
          size: 1
          annotations:
            rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
              {"deleteAfter": ["router"]}
          template:
            spec:
              containers:
                - name: leader
                  image: prefill-leader:v1

        - name: worker
          size: 4
          annotations:
            rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
              {"deleteAfter": ["router"]}
            rolebasedgroup.workloads.x-k8s.io/component-discovery: |
              {
                "addressRefs": [
                  {"env": "LEADER_ADDR", "component": "leader", "index": 0}
                ],
                "portRefs": [
                  {"env": "LEADER_GRPC_PORT", "component": "leader", "portName": "leader-grpc"}
                ]
              }
          template:
            spec:
              containers:
                - name: worker
                  image: prefill-worker:v1

        - name: router
          size: 1
          annotations:
            rolebasedgroup.workloads.x-k8s.io/component-depends-on: |
              {"startAfter": ["leader", "worker"]}
          template:
            spec:
              containers:
                - name: router
                  image: prefill-router:v1
```

每个实例创建 6 个 Pod（1 leader + 4 worker + 1 router），具备有序启动和自动地址/端口注入。

## 形态对比

| 特性 | standalone | leaderWorker | customComponents |
|---------|------------|--------------|------------------|
| 每实例 Pod 数 | 1 | 1 + N（leader+workers） | 多个异构 |
| Pod 类型 | 相同 | 相同（带补丁） | 不同 |
| 使用场景 | 简单服务 | TP 推理 | 分离式 |
| 后端工作负载 | RoleInstanceSet | RoleInstanceSet | RoleInstanceSet |

## 示例

- [Standalone 形态](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/standalone-pattern.yaml)
- [Leader-Worker 形态](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/leader-worker-pattern.yaml)
- [Custom Components 形态](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/custom-components-pattern.yaml)
- [带顺序与发现的 Custom Components](https://github.com/sgl-project/rbg/tree/main/examples/basic/rbg/patterns/custom-components-ordered-discovery.yaml)
