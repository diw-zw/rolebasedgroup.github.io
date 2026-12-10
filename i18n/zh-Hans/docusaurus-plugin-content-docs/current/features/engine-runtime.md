---
id: engine-runtime
title: Engine Runtime Profile
---

# Engine Runtime Profile

ClusterEngineRuntimeProfile 是一个集群级 CRD，定义可复用的 sidecar、init container 和卷配置，并附带可修改既有角色容器的增量容器补丁。这些 Profile 可注入角色 Pod，在多个 RoleBasedGroup 之间提供一致的运行时依赖。

## 概述

引擎运行时 Profile 适用于：
- **GPU 驱动注入**：自动注入 GPU 驱动 init container
- **监控 sidecar**：添加 Prometheus exporter 或日志 agent
- **共享依赖**：为所有推理 Pod 提供通用运行时库
- **一致配置**：所有角色使用相同的 sidecar 配置

## 常用做法

- **到处注入 sidecar** —— 仅用 `profileName` 引用 Profile。在 `customComponentsPattern` 和 `standalonePattern` 下，片段会到达每个组件；在 `leaderWorkerPattern` 下只到达 leader——即该形态的默认组件集。参见[使用 Engine Runtime Profile](#using-engine-runtime-profiles)。
- **把投递限定到单个组件** —— 在引用上加 `component: <name>`。片段只会落到该组件的 Pod；同角色的其他组件、同一 Profile 的其他组件都不受影响。`customComponentsPattern` 下该名称是已声明的组件（见[custom-components 示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime/engine-runtime-custom-components.yaml)）；`leaderWorkerPattern` 下是 `leader` 或 `worker`；`standalonePattern` 下是角色自身名称。
- **包装引擎命令** —— profile 侧的 `/command/0` 插入会前置到目标声明的 `command` 之前（多元素前缀按[逆序](#profile-side-patches)书写）；角色声明 `command`，并通过 `args` 重新声明镜像默认参数。参见[补丁语法](#patch-grammar)。
- **给引擎容器加 env 或挂载** —— 在 `targetContainers` 中列出容器，把修改写进该条目的 `extraPatches`（五个根、任意索引），或让 Profile 的 `containerPatches` 在其上生效。参见[同意与目标](#consent-and-targets-the-reference-side)。
- **从旧的 `containers` 合并迁移** —— 用 `targetContainers[].extraPatches` 替代 `engineRuntimes[].containers` 的 env/args 追加：一套语法覆盖所有修改，还能精确寻址 init container 和 volumeMounts。参见[从旧的 `containers` 合并迁移](#migrating-from-the-legacy-containers-merge)。

## ClusterEngineRuntimeProfile CRD

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: ClusterEngineRuntimeProfile
metadata:
  name: nvidia-runtime-profile
spec:
  initContainers:
    - name: gpu-driver-init
      image: nvidia/gpu-driver:init
      command: ["/bin/sh", "-c", "echo 'GPU driver initialized'"]
      volumeMounts:
        - name: gpu-lib
          mountPath: /usr/local/lib/gpu
  containers:
    - name: gpu-monitor
      image: nvidia/gpu-monitor:latest
      ports:
        - containerPort: 9090
          name: metrics
      resources:
        requests:
          cpu: "100m"
          memory: "128Mi"
  volumes:
    - name: gpu-lib
      emptyDir: {}
```

### 关键字段

| 字段 | 说明 |
|-------|-------------|
| `initContainers` | 要注入的 init container |
| `containers` | 要注入的 sidecar 容器 |
| `volumes` | 要注入的卷 |
| `containerPatches` | Profile 侧补丁列表：**无目标**的有序条目——每条只设置一个补丁字段，目前为 `jsonPatch`，即标准 RFC 6902 仅 `add` 操作——每个条目在引用它的 `engineRuntimes[]` 条目所列的每个 `targetContainers` 地址上按列表顺序生效。可选，1–32 项 |

### `updateStrategy`（已废弃）

`updateStrategy` 在两个已发布版本中均已废弃：它被接受但从未被消费，且不可变性（见下文）消除了它本应管辖的面——被引用 Profile 的 `spec` 不能变化，因此不存在“变更何时触达既有工作负载”的问题需要管辖。该字段对存量对象仍被接受（枚举 `NoUpdate`/`RollingUpdate`，默认 `NoUpdate`，OpenAPI schema 中渲染 `Deprecated:` 标记），并将在下一个 API 版本边界连同 `injectContainers` 一起移除。Profile 修订以新 Profile 形式发布；参见[Profile 可变性](#profile-mutability)。

## 容器补丁

模型两侧共用一套补丁语法：渲染期将 RFC 6902 JSONPatch 应用于已渲染容器。`containerPatches` 是 **Profile** 侧：无目标条目——集群级发布者无法知道消费者的容器名——每条在引用角色列出的每个地址上生效。**角色**侧承载同一引用：每个 `targetContainers` 条目既在某个命名容器上同意 Profile 的补丁，又携带该容器的角色自有 `extraPatches`，并落在 Profile 之后。

### 补丁语法 {#patch-grammar}

每个补丁条目只设置一个补丁格式字段——目前只有 `jsonPatch`；未来格式以兄弟字段加入。`jsonPatch` 字段承载 RFC 6902，仅 `add`：

- `op` 必须为 `add`（schema 枚举；`replace` 是保留值，未实现）。
- `path` 是**相对目标容器**的 RFC 6901 指针，限定为元素指针——`<root>/<element>`，`<element>` 为 `-`（追加）或数字索引（插入）——仅允许五个根：

| 根 | 容器字段 | 值类型 |
|---|---|---|
| `/command` | `command` | string |
| `/args` | `args` | string |
| `/env` | `env` | corev1.EnvVar，`name` 唯一 |
| `/volumeMounts` | `volumeMounts` | corev1.VolumeMount |
| `/securityContext/capabilities/add` | `capabilities.add` | string |

- `value` 是要插入的 JSON 值，形状对应 path 的元素——argv 与 capability 元素为字符串，`/env` 为 `EnvVar` 对象，`/volumeMounts` 为 `VolumeMount` 对象。写入时按任意 JSON 接受，渲染时反序列化为具体 corev1 类型；形状不匹配是渲染错误，归属补丁作者对象。

**根允许列表按侧不对称。** Profile 侧条目只能寻址 `/env`、`/volumeMounts` 和 `/command/0`。`/args`（任意元素）、`i > 0` 的 `/command/<i>`、`/securityContext/capabilities/add` 是仅角色侧可用的根：Profile 侧条目寻址它们是渲染错误，归属 Profile。这种划分依据知识所在位置——kubelet 将 `command` 和 `args` 拼接为一个 argv，切分点属于角色作者的约定，发布者不可见；`/env` 和 `/volumeMounts` 按名称寻址且形状无关；`/command/0`（对拼接后 argv 的边界操作）在任何约定下都相同，因而是 Profile 侧唯一的 argv 载体。角色侧条目保留全部五个根、任意索引——其作者书写了该形状。

### Profile 侧补丁 {#profile-side-patches}

```yaml
spec:
  containerPatches:
    - jsonPatch:
        op: add
        path: /env/-
        value: {name: NCCL_DEBUG, value: INFO}
    - jsonPatch:
        op: add
        path: /volumeMounts/-
        value: {name: gpu-lib, mountPath: /usr/local/lib/gpu, readOnly: true}
    - jsonPatch:
        op: add
        path: /command/0
        value: bash
```

多个 `/command/0` 头插按顺序堆叠，**靠后**的规则最终位于 argv **最左**，因此多元素包装前缀要逆序书写——**逆序包装约定**：

```yaml
spec:
  containerPatches:
    # 最终 argv: [/opt/ik/wrap, --, exec, <原始 command...>]
    - jsonPatch: {op: add, path: /command/0, value: exec}
    - jsonPatch: {op: add, path: /command/0, value: --}
    - jsonPatch: {op: add, path: /command/0, value: /opt/ik/wrap}
```

`/command/0` 插入要求目标容器**声明 `command`**：否则插入会创建一个并静默丢弃镜像 ENTRYPOINT，因此渲染器会以指名容器的错误拒绝并要求声明。在 Kubernetes 中声明 `command` 会替换镜像 ENTRYPOINT *并*丢弃其默认 Cmd——镜像带默认参数的容器（`nginx -g 'daemon off;'`）需通过 `args` 重新声明，kubelet 会将其拼在 `command` 之后。同样的选择性规则也约束 `/args`：向既未声明 `command` 也未声明 `args` 的容器追加会被拒绝，因为这会丢弃容器从未选择退出的默认 Cmd 参数。

### 同意与目标：引用侧 {#consent-and-targets-the-reference-side}

补丁只在角色同意处生效。引用的 `targetContainers` 按**容器**组织其容器面：每个被触碰的容器一条，以 `name` 为键——角色声明或 Profile 声明均可。列出名称即**同意**：Profile 的 `containerPatches` 在该容器生效，条目自身的 `extraPatches` 承载该容器的角色补丁规则并落在 Profile 之后。同意、寻址与角色自有补丁集中在一处，移除引用不会在角色模板中留下残余。

```yaml
engineRuntimes:
  - profileName: nvidia-runtime-profile
    component: worker              # targetContainers 需要 component
    targetContainers:
      - name: inference-engine      # 角色声明；列出 = 同意
        extraPatches:               # 该容器的角色自有规则
          - jsonPatch:
              op: add
              path: /securityContext/capabilities/add/-
              value: SYS_RESOURCE
```

约束引用侧的规则：

- `targetContainers` **要求** `component` —— 准入 webhook 的共享校验在写入时拒绝缺少命名组件的列表，但有一个豁免：`standalonePattern` 下形态只有唯一一个以角色名命名的组件，因此不带 component 但带 `targetContainers` 的引用与 `component: <角色名>` 范围完全一致——有效集合与所有权相同。补丁维度始终作用于唯一的命名组件；形态的默认组件集（省略 `component` 时）纯粹是 Pod 级注入的兼容路径。
- 该列表是以 `name` 为键的 map，apiserver 会在写入时拒绝同一容器出现两次。
- 条目名称解析到仅由*另一个*引用或 Profile 注入的容器是渲染错误；与 Profile 声明容器同名但角色模板也声明的名称，解析为角色拥有的容器。
- 条目可以像命名 sidecar 一样命名 init container——语法按名称而非类别区分目标。
- **无目标补丁**：如果引用的所有 `targetContainers` 条目都不指向角色声明的容器——因为引用未列 `targetContainers`，或所列条目都指向 Profile 声明的容器——而 Profile 声明了 `containerPatches`，则补丁无处生效，渲染**成功**，并记录 `UnaimedContainerPatch` 警告事件——Profile 新增 `containerPatches` 不会破坏既有引用工作负载。

### `component`

| 形态 | 省略 `component` | 有 `component` |
|---|---|---|
| leaderWorkerPattern | 仅 `{leader}`（main 的 worker 侧 sidecar 跳过） | `{component}` |
| customComponentsPattern | 所有已声明组件 | `{component}` |
| standalonePattern | 唯一隐式组件 | **角色自身名称**——standalone 组件以角色名命名，其他名称是渲染错误 |

leaderWorkerPattern 下的 `component: worker` 是新能力而非收窄：它能到达 main 默认路径从不触碰的组件。一个引用最多命名一个组件；角色通过多个同 `profileName` 引用在多个组件中消费同一 Profile。同一 Profile 的两个引用的有效组件集相交是渲染错误（范围所有权）——leaderWorkerPattern 下唯一合法的组合是省略 `component` 的引用与 `component: worker` 并存。

`injectContainers` 是惰性的：该字段早于本同意模型，无任何代码读取它，取值被接受但忽略，将在下一 API 版本边界移除。

## 使用 Engine Runtime Profile {#using-engine-runtime-profiles}

在 RoleBasedGroup 中通过 `engineRuntimes` 字段引用 Profile。只设置 `profileName` 的引用将片段投递到形态默认组件集，渲染结果与本特性之前逐字节一致；同时命名 `component` 的引用把投递收窄到该组件，并可携带 `targetContainers`：

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: gpu-inference
spec:
  roles:
    - name: prefill
      replicas: 2
      # 省略 component：片段注入形态默认组件集
      # （leaderWorkerPattern 下仅 leader）
      engineRuntimes:
        - profileName: nvidia-runtime-profile
      leaderWorkerPattern:
        size: 2
        template:
          spec:
            containers:
              - name: prefill-main
                image: inference-engine:latest
                resources:
                  limits:
                    nvidia.com/gpu: "1"

    - name: decode
      replicas: 4
      # component + targetContainers：片段投递到命名组件；
      # Profile 的 containerPatches 在列出的容器上生效，
      # 之后条目的 extraPatches 落在其后
      engineRuntimes:
        - profileName: nvidia-runtime-profile
          component: worker
          targetContainers:
            - name: decode-main
              extraPatches:
                - jsonPatch:
                    op: add
                    path: /env/-
                    value: {name: GPU_WRAPPER_SITE, value: /opt/gpu/site}
      leaderWorkerPattern:
        size: 2
        template:
          spec:
            containers:
              - name: decode-main
                image: inference-engine:latest
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

### engineRuntimes 配置

| 字段 | 说明 |
|-------|-------------|
| `profileName` | 要使用的 ClusterEngineRuntimeProfile 名称（必需） |
| `component` | 引用限定的组件：leaderWorkerPattern 下为 `leader` 或 `worker`，customComponentsPattern 下为已声明组件名，standalonePattern 下为角色自身名称。省略时，片段（及旧 `containers` 合并）投递到形态默认组件集——leaderWorkerPattern 下仅 leader，customComponentsPattern 下为每个已声明组件，standalonePattern 下为唯一的角色名组件。设置 `targetContainers` 时必需，standalonePattern 例外：不带 component 但带 `targetContainers` 的引用自动限定为角色自身名称 |
| `targetContainers` | 该引用触碰的每个容器一条：`name` 既是对该容器上 Profile `containerPatches` 的同意，也是条目自身 `extraPatches` 的寻址。角色声明或 Profile 声明的名称，容器与 init container 皆可；需要 `component`（上述 standalonePattern 豁免）；重复名称在写入时被拒绝 |
| `containers` | 旧方式：角色提供的 env/args 追加到 Profile 声明的容器，限定在引用的组件范围内；已被 `targetContainers[].extraPatches` 取代——见下文“从旧的 `containers` 合并迁移” |
| `injectContainers` | 惰性：接受但忽略，无代码读取；将在下一 API 版本边界移除 |

### EngineRuntimeTargetContainer

| 字段 | 说明 |
|-------|-------------|
| `name` | 该条目寻址的已渲染容器（必需）：角色声明或 Profile 声明。列出名称是唯一的开关——它既同意该容器上的 Profile 补丁，*又*固定条目自身 `extraPatches` 的落点 |
| `extraPatches` | 该条目容器的角色自有 RFC 6902 补丁规则，在 Profile 的 `containerPatches` 之后按列表顺序应用——五个根、任意索引。可选，1–32 项 |

## 注入行为

角色引用引擎运行时 Profile 时，投递遵循引用范围：命名的 `component`，或省略 `component` 时形态的默认组件集——按渲染路径决定，即哪些模板携带 sidecar 注入器：

| 渲染路径 | 接收 Pod 级注入的模板 |
|---|---|
| RoleInstanceSet、standalonePattern 或 customComponentsPattern | 每个组件模板 |
| RoleInstanceSet 或 LWS，leaderWorkerPattern | 仅 leader 模板（worker 链路不含 sidecar 注入器） |
| 旧版 Deployment / StatefulSet（已废弃） | 唯一的角色模板 |

旧版行以及 leaderWorkerPattern 行中的 LWS 部分记录既有行为：这些面已废弃；所有新维度都限定在 RoleInstanceSet 路径；废弃路径的渲染对其可携带的引用原样保留 main 的行为。新字段在那里被拒绝而非被赋予含义——写入时通过搭载既有 webhook 的共享校验函数（含工作负载类型注解切换）；渲染时针对 webhook 缺失窗口放行的对象。leaderWorkerPattern 下 `component: worker` 是新能力而非收窄：它到达默认路径从不触碰的组件。

每个已渲染组件模板的应用顺序：

1. **Pod 级注入** —— 来自 Profile 的 init container、sidecar 和卷，按名称 append-if-missing，按 `engineRuntimes` 列表顺序逐引用处理
2. **旧 `containers` 合并** —— 角色提供的 env/args 追加到 Profile 声明的容器，按引用交错（紧跟该引用的 stage-1 追加之后），限定在引用的有效范围内
3. **Profile 侧 `containerPatches`** —— Profile 的无目标规则在每个列出的 `targetContainers` 地址上生效，对覆盖该组件的每个引用按 `engineRuntimes` 列表顺序；仅 Profile 侧根（`/env`、`/volumeMounts`、`/command/0`）
4. **角色侧 `extraPatches`** —— 每个条目对其容器的自有规则，按同样引用顺序，五个根、任意索引，最后应用——角色写的落在它写的地方

Stage 1 与 2 按引用交错；两个补丁阶段按作者分阶段——对每个覆盖引用先完成 stage 3，任何引用才开始 stage 4——因此后一个引用的 Profile 侧插入永远无法落在前一个引用的角色侧插入之前。角色补丁最后落地：角色侧 `/command/0` 插入即渲染后 command 的索引 0；角色侧 command 根插入落在同一容器 Profile 侧插入之前时，会发出 `EngineRuntimeWrapShadowed` 警告事件而非失败，因此包装遮蔽永不静默。

补丁阶段（3–4）运行在内置 env 注入器**之后**——后者会跨模板的每个容器对 env 条目去重并重排：最后运行保证补丁语法是其所追加条目的唯一写入者。`RBG_` env 前缀属于控制器自身注入——第三所有权类，既非角色也非 Profile 内容——任一侧的补丁条目创建 `RBG_` 前缀名称都是渲染错误；同一保留也覆盖命名控制器 `rbg-cluster-config` 卷的 volumeMount。

### 重复名称与跨 Profile 冲突

- **env 名称按位置解决，而非拒绝。** Kubernetes 按顺序应用容器 env 列表，同名最后条目胜出。**角色侧追加既有名称即覆盖动作**——它落在最后并按位置胜出，与旧 `containers[].env` 合并的覆盖一致。**Profile 侧规则只能提供默认值**：目标已有名称的条目必须通过 `/env/0` 头插落在角色条目*之前*，使角色靠后的条目胜出；Profile 侧对角色拥有名称的 `-` 追加是渲染错误——Profile 内容在同名竞争中永不胜过角色内容。同一补丁列表内创建相同 env 名称的两条在两侧都是错误。**合法**插入的名称若目标已从其他来源携带——角色模板、另一引用或另一补丁侧——不会失败：靠后条目按位置胜出，`EngineRuntimeEnvCollision` 警告事件会指名容器、env 名、两个来源和胜者。旧 `containers[].env` 合并早于同意模型，不发该事件。
- **volumeMounts 仅在字段完全相等时幂等。** 补丁挂载的 `(name, mountPath)` 键与既有条目匹配时，只有当反序列化的 `VolumeMount` 结构完全相等才是 no-op——`readOnly`、`subPath`、`subPathExpr`、`mountPropagationMode`、`recursiveReadOnly` 连同键一起比较，缺失字段与显式零值视为相等。部分匹配是渲染错误，归属补丁作者对象。同一卷挂到不同 `mountPath` 是合法的二次挂载；`mountPath` 已被不同卷名占用是渲染错误。
- **capability 原样透传，无归一化。** 渲染器不持有 capability 列表——格式合法的未知名称静默通过，由运行时决定，与手写 Pod spec 一致。一种形式风险会收到归属角色的渲染期警告事件：不符合规范大写形式的名称（`SYS_ADMIN`）。两种形式危险性不同：小写（`sys_resource`）在 containerd 和 CRI-O 上都有效——属于风格警告；`CAP_` 前缀名称（`CAP_SYS_ADMIN`）只在 CRI-O 有效（它会归一化前缀）；containerd 会静默丢弃。重复 capability 是幂等 no-op。
- **跨 Profile 名称冲突。** 两个不同 Profile 声明相同容器或卷名时，靠前的引用胜出，靠后 Profile 的同名条目被跳过——被跳过的容器可能是运维者以为存在的控制组件，因此跳过以 `EngineRuntimeNameCollision` 警告事件呈现。Profile 发布者应为容器和卷名加前缀，避免跨发布者冲突。

任何阶段错误——未知目标容器、同一列表内重复 env 名、值形状不匹配、Profile 侧条目寻址仅角色侧根——都会使整个渲染失败：控制器发出指名所属侧和索引的 `EngineRuntimeRenderFailed` 警告事件；不会投递部分补丁的模板。

### 从旧的 `containers` 合并迁移 {#migrating-from-the-legacy-containers-merge}

旧 `containers` 字段保持原样支持：完整的 `corev1.Container` 对象，其 `env` 和 `args` 追加到 Profile 声明的容器，其他字段静默忽略，限定在引用的组件范围内。它是对本质上始终是补丁的操作的不精确语法——其 `env` 追加与角色侧 `extraPatches` `/env/-` 条目是同一覆盖动作，其 `args` 追加即角色侧 `/args/-` 条目。新的角色自定义应使用 `targetContainers[].extraPatches`：一套语法覆盖所有修改，可精确寻址容器*和* init container（旧合并对 init container 目标静默 no-op），以及挂载（旧合并完全无法投递 volumeMount）。

## 示例：GPU 驱动 + 监控 Profile

```yaml
# 第 1 步：创建 Profile
apiVersion: workloads.x-k8s.io/v1alpha2
kind: ClusterEngineRuntimeProfile
metadata:
  name: nvidia-runtime-profile
spec:
  initContainers:
    - name: gpu-driver-init
      image: nvidia/driver-init:latest
      command: ["/install-driver.sh"]
      volumeMounts:
        - name: nvidia-lib
          mountPath: /usr/local/nvidia
  containers:
    - name: dcgm-exporter
      image: nvidia/dcgm-exporter:latest
      ports:
        - containerPort: 9400
          name: metrics
      resources:
        requests:
          cpu: "100m"
          memory: "128Mi"
  volumes:
    - name: nvidia-lib
      emptyDir: {}
  containerPatches:
    - jsonPatch:
        op: add
        path: /volumeMounts/-
        value:
          name: nvidia-lib
          mountPath: /usr/local/nvidia
          readOnly: true

---
# 第 2 步：在 RoleBasedGroup 中使用
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: inference-with-monitoring
spec:
  roles:
    - name: inference
      replicas: 4
      engineRuntimes:
        - profileName: nvidia-runtime-profile
          # component + targetContainers：片段投递到 worker 组件；
          # Profile 的 containerPatches 在列出的容器上生效，
          # 之后条目的 extraPatches 落在其后
          component: worker
          targetContainers:
            - name: inference-engine
              extraPatches:
                - jsonPatch:
                    op: add
                    path: /env/-
                    value:
                      name: GPU_WRAPPER_SITE
                      value: /opt/gpu/site
      leaderWorkerPattern:
        size: 2
        template:
          spec:
            containers:
              - name: inference-engine
                image: sglang:latest
                resources:
                  limits:
                    nvidia.com/gpu: "1"
```

最终 worker Pod 包含：
- GPU 驱动 init container（挂载 NVIDIA 库卷）
- 用于 GPU 指标的 DCGM exporter sidecar
- `inference-engine` 容器通过同意的 Profile 补丁挂载 `nvidia-lib`，之后应用角色自有 env 条目

leader 组件按自身模板原样渲染：引用的 `component` 范围将片段与补丁都隔离在外。

上例为示意——其镜像假设 GPU 节点。同一形状的完整可运行变体（公开可拉取镜像、Profile init container 实际安装的包装器、通过 `args` 重新声明的镜像默认参数）已提交到 [examples/basic/engine-runtime](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime/engine-runtime-profile.yaml)。

## Profile 可变性 {#profile-mutability}

Profile 在被引用期间不可变。只要任何存活的 RoleBasedGroup（或 spec 内嵌完整引用列表的 RoleBasedGroupSet）携带指向该 Profile 的 `engineRuntimes` 条目，其 `spec` 即被冻结；标签和注解仍可编辑以供运维使用，创建不受限（全新 Profile 天然无引用；webhook 只拦截 UPDATE 和 DELETE）。删除由同一准入检查关闭：webhook 拦截 DELETE 并在存活引用存在时拒绝，这在下述可接受交错之外，于第一次写入时即封死“删除 + 同名重建”的绕过路径；在该交错窗口内，重建会落在一个悬空引用上，即下文指名的结果。故意不在 webhook 之外设置 in-use finalizer：注册为 `failurePolicy: Fail` 时，宕机或不可达的 webhook 会让写入闭环失败；而 webhook 配置被卸载时冻结完全失效——finalizer 只会不一致地执行被废弃策略的一个侧面。最后一个引用移除时冻结解除：Profile 回到被采用前可自由编辑、可删除的状态。

需要修改被引用 Profile 的发布者应将修订发布为**新 Profile**——`vllm-runtime-v2` 与 `vllm-runtime` 并存；消费角色逐个迁移引用，每次迁移都是角色作者对新内容的显式再同意。没有编排机制：旧 Profile 继续服务未迁移角色，只要集群是异构的，两个版本就并行运行；最后一个引用离开后，旧 Profile 重新可编辑或可删除。保留旧 Profile 本身也是回滚手段：恢复对它的引用是角色侧编辑，与其他编辑一样接受审查。

执行者是 ClusterEngineRuntimeProfile 校验 webhook：更新时比较 `old.spec` 与 `new.spec`，存在存活引用时拒绝实质性变更；删除时存在任何存活引用即拒绝。webhook 条目作为发布产物（chart / `config/webhook/manifests.yaml`）随安装应用；控制器镜像只修补既有 webhook 配置（其 caBundle），从不创建或恢复它们，因此移除条目后重新启用准入意味着重新应用配置，而非仅滚动镜像。它通过未缓存查询在全集群范围内检查 RoleBasedGroup 与 RoleBasedGroupSet 的引用——Profile 写入是罕见的平台操作，成本可忽略；跳过 informer 缓存消除了下文窗口的陈旧缓存变体。Set 的 group 模板即使副本数为零也算引用，无需子 RoleBasedGroup。拒绝信息指名引用对象并指向新 Profile 工作流。自首个发布版本起直接拒绝、没有警告窗口，依据的是 API 阶段而非字段调研：两个已发布的 ClusterEngineRuntimeProfile 版本均为 alpha，Kubernetes API 规范允许 alpha 阶段不设过渡期地做出破坏性变更，且 Profile 特性尚无已知采用者，因此升级不会改变任何既有引用的可编辑性。

引用创建窗口的三种交错被接受；每种都需要罕见的组合——一次 Profile 写入与一次引用创建同时在途——恰好落在未缓存查询窗口内。第一，角色创建真正在途而 Profile 更新通过检查：更新被准入时 Profile 无引用，角色首次渲染读到更新后内容——渲染成功，与 Profile 被引用前被编辑无法区分。第二，同一窗口遇上 Profile DELETE：删除在引用角色被存储之前对无引用集群准入，悬空引用在下一次渲染时如同缺失 Profile 一样失败（`EngineRuntimeRenderFailed`）——除非先有同名 Profile 被重建，此时悬空引用解析到重建对象，角色静默消费其内容，无渲染失败、无漂移信号（CREATE 不算被引用 Profile 的 spec 变更，追踪状态在当前 generation 重新基线化）。第三，搭上更新窗口：引用角色在更新提交前被存储并渲染，其后续重渲染在存活引用上消费已变更内容——静默内容漂移，是窗口被接受的残余，控制器的警告事件是唯一信号。控制器为缺失、配置错误或被卸载的 webhook 兜底：在被引用 Profile 上观测到 spec 变更时发出 `EngineRuntimeProfileMutatedWhileReferenced` 警告事件——该信号只在 webhook 未拦截的 spec 变更路径上触发，是 webhook 缺席的证据而非变更被批准的证据。

控制器在 Profile 的 `status` 中维护引用状态，作为展示与检测面。渲染从不查询它——渲染照旧读取 `spec`，执行权在 webhook，status 永远不是权威。

- `status.referenceCount`：存活引用计数（RoleBasedGroup 与 RoleBasedGroupSet group 模板），以 `REFERENCES` 打印列呈现，运维者在尝试编辑或删除前即可在 `kubectl get` 中看到冻结。
- `status.referencedGeneration`：Profile 开始被引用时的 `metadata.generation`，在无引用到被引用的转换时记录，最后一个引用离开时清除。`metadata.generation` 只在 spec 变更时递增，因此记录基线与当前 generation 不再匹配即证明基线记录后 spec 变化：一次被绕过的写入，或控制器从未观测到的零引用窗口内的合法编辑。被引用期间基线不刷新，漂移在引用集排空前持续可见。
- `Frozen` condition：被引用时为 `True`（reason `Referenced`），当 `metadata.generation` 不再匹配 `referencedGeneration` 时翻转为 reason `SpecChangedWhileReferenced`。

控制器只在变更时写 status，避免无关调和的抖动。被绕过的 spec 编辑还会在 Profile 上发出 `EngineRuntimeProfileMutatedWhileReferenced` 警告事件，按 condition-reason 翻转去重，不会每次调和重复触发。

## 警告事件与准入错误

以下每个警告都发在拥有引用的 RoleBasedGroup 上——`EngineRuntimeProfileMutatedWhileReferenced` 除外，它发在 Profile 自身——且均不致命于无关角色。`UnaimedContainerPatch`、`EngineRuntimeNameCollision` 和 `EngineRuntimeEnvCollision` 只在状态切换时触发——同一配置持续期间去重——`EngineRuntimeProfileMutatedWhileReferenced` 同样（按 condition-reason 翻转去重）。`EngineRuntimeRenderFailed`、`EngineRuntimeWrapShadowed` 和 `EngineRuntimeCapabilityFormHazard` 在每次重新观测到它们的调和中都会再次触发，这是有意设计：持续存在的渲染失败、被遮蔽的包装或有风险的 capability 形式应持续浮出。警告事件是对合法但很可能非预期行为的信号；渲染失败总是 `EngineRuntimeRenderFailed` 事件加上模板投递失败，绝不是静默的部分补丁。

| 事件 / 错误 | 含义 | 处理方式 |
|---|---|---|
| `EngineRuntimeRenderFailed` | 违反了渲染阶段规则。最常见触发：引用不存在的 Profile（拼写错误，或 Profile 在 webhook 被绕过的情况下被删除），或违反写入时规则——存在性、词汇表、重叠——的存量对象（因为写入时没有 webhook）；解析器在渲染时重新运行 webhook 校验。其余：未知目标容器、同一补丁列表内重复 env 名、值形状不匹配、Profile 侧条目寻址仅角色侧根、向未声明 `command` 的容器做 `command` 插入——插入会创建一个并静默丢弃镜像 ENTRYPOINT——或向既未声明 `command` 也未声明 `args` 的容器做 `args` 插入——插入会创建它们并静默丢弃镜像 CMD。消息指名问题对象——补丁规则失败还会指名所属侧和补丁索引；不投递任何模板。 | 修复事件指名的问题对象（Profile 或角色）——事件消息描述的就是实际形态 |
| `UnaimedContainerPatch` | 引用的所有 `targetContainers` 条目都不指向角色声明的容器——要么引用未列 `targetContainers`，要么所列条目都指向 Profile 声明的容器——而 Profile 声明了 `containerPatches`，补丁无处生效。渲染成功——Profile 新增补丁不会破坏既有引用工作负载。 | 在引用的某个 `targetContainers` 条目中命名角色声明的容器，或删除补丁 |
| `EngineRuntimeNameCollision` | 两个不同 Profile 声明相同容器或卷名；靠前的引用胜出，靠后 Profile 的条目被跳过——被跳过的容器可能是运维者以为存在的控制组件。 | 重排 `engineRuntimes` 改变胜者，或让 Profile 发布者为容器和卷名加前缀 |
| `EngineRuntimeEnvCollision` | 合法的 env 插入，其名称目标已从其他来源携带；靠后条目按位置胜出。 | 检查覆盖是否有意为之；角色的同名条目即覆盖动作 |
| `EngineRuntimeWrapShadowed` | 角色侧 command 根插入落在同一容器 Profile 侧插入之前，角色的包装遮蔽了 Profile 的。 | 决定哪个包装是有意的；如果两个都要，合并为一个 |
| `EngineRuntimeCapabilityFormHazard` | capability 名称不符合规范大写形式。两种形式危险性不同：小写（`sys_resource`）在 containerd 和 CRI-O 上都有效——警告是风格问题，不是故障；`CAP_` 前缀名称（`CAP_SYS_ADMIN`）只在 CRI-O 有效（它归一化前缀），containerd 会静默丢弃；未知名称被 containerd 静默丢弃、被 CRI-O 拒绝。 | 写规范形式（`SYS_RESOURCE`） |
| `EngineRuntimeProfileMutatedWhileReferenced` | 控制器在被引用 Profile 上观测到 spec 变化：要么是 webhook 未拦截的写入（webhook 缺失、配置错误或被卸载），要么是控制器从未观测到的零引用窗口内的合法编辑——消息指名两者，webhook 健康时第二种是原因，重新应用它毫无作用。不是变更被批准的证据。 | 阅读 `Frozen` condition 的消息，检查 webhook 配置后再从发布产物重新应用；无论如何，按[Profile 可变性](#profile-mutability)处理已变更内容：将引用迁移到新 Profile |
| frozen-profile 准入错误 | ClusterEngineRuntimeProfile webhook 拒绝了被引用 Profile 的 spec 更新或删除，指名引用对象。 | 将修订发布为新 Profile 并逐个迁移引用，或先移除引用 |

## 升级与回滚

用一次 `helm upgrade` 升级：chart 会在控制器之前应用 CRD。只有在升级完成后才写入 `component`、`targetContainers` 和 `containerPatches`，因为旧控制器会忽略它们。`helm rollback` 保留新 CRD，因此回滚到本版本之前要先移除这些字段。chart README 的[升级章节](https://github.com/sgl-project/rbg/tree/main/deploy/helm/rbgs/README.md#upgrading)覆盖完整流程，完整的控制器×CRD 行为矩阵见 [KEP 的升级/降级策略](https://github.com/sgl-project/rbg/tree/main/keps/531-engine-runtime-profile-injection/README.md)。

## 使用场景

- **GPU 基础设施**：注入 NVIDIA 驱动、DCGM exporter、GPU 工具
- **可观测性**：添加 Prometheus exporter、日志 agent、tracing sidecar
- **安全**：注入安全扫描器、证书管理器
- **通用依赖**：跨多个推理部署的共享库

## 示例

- [Engine Runtime Profile 示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime/engine-runtime-profile.yaml)
- [customComponentsPattern 下的范围投递](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime/engine-runtime-custom-components.yaml)
