---
title: "运行时集成与生命周期钩子"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

沿用健康的[单节点部署](./standalone.md)，也可以从[镜像更新](./inplace-update.md)完成后的状态开始。保留 DeepSeek V4.1 Flash、TP4、每 Pod 4 张 GPU、模型 PVC 和 8999 端口。本章分两步：先把 Patio 注入 `inference` Pod，再配合独立部署的排空处理程序，演练删除一个新增实例。

引入 Runtime Profile 的原因是复用。同一个 sidecar、卷或容器补丁可以在集群级 Profile 里声明一次，再被多个服务引用，而不必复制进每个 Pod 模板。本章以 Patio 作为示例 sidecar，机制本身并不限于 Patio。

使用测试命名空间，准备兼容的 Patio 镜像、按该版本及 SGLang 验证过的 `events.yaml`，以及支持 Engine Runtime Profile 和角色生命周期字段的 CRD、控制器及 webhook。回调文件和排空处理程序是环境前提，本章不会编造通用回调或排空 API；未准备好时，跳过对应的注入或删除演练。

`ClusterEngineRuntimeProfile` 保存可复用的辅助容器、卷和容器补丁，控制器会把它们合并到 `engineRuntimes` 引用的 Pod 中。下图除本例的 Patio 辅助容器外，还展示其周围的可选扩展。

<BestPracticeDiagram kind="runtime-overview" />

图：蓝线表示配置引用、注入和依赖文件准备，绿虚线表示启动、生命周期控制和扩展回调，橙线表示指标、模型、缓存或请求的数据路径。Patio 是 Runtime Sidecar（辅助容器）的一种实现；Wrapper 包装启动命令，Plugins 在引擎容器内扩展引擎，两者均为可选。共享卷供 Sidecar 和引擎容器挂载。

Model Store 保存模型权重，KV Store 保存 KV Cache（Key/Value 缓存），观测服务收集指标和追踪。缓存转储与恢复、引擎扩展和观测接入取决于实际 Runtime、引擎及其配置；这些外部服务需要单独部署。

## 请求路径与运行时协作

动手配置前，先分清两条路径。Router 把推理请求发给 Engine；Patio 是与引擎同 Pod 的辅助容器（Sidecar），负责引擎生命周期协作和指标；Wrapper 是可选的启动适配程序，用来包装引擎原命令。这些组件都不在推理请求的转发路径上。

`ClusterEngineRuntimeProfile`（下文简称 Profile）是集群级资源，集中定义辅助容器、初始化容器、卷和容器补丁。`roleTemplates` 只在单个 RBG 内复用，Profile 则可以服务多个 RBG。注入前先确认所用 Patio 版本的回调配置、引擎接口和权限。

### 两种运行时接法

<BestPracticeDiagram kind="runtime-comparison" />

图：形式 A 用 Wrapper 包装引擎启动命令，形式 B 不配置 Wrapper，直接使用引擎 HTTP 接口。两种形式采用相同布局；向下箭头推进实例生命周期，向上箭头反馈状态，虚线表示运行时协作。两种形式中，Router 都直接把推理请求发给 Engine。

## 注入公共容器

替换下方完整 Profile 的 `PATIO_IMAGE`，保存为 `inference-patio-v1.yaml`。先在本地准备 `events.yaml`，再在 `single-engine` 所在命名空间创建 ConfigMap。引擎地址使用已有的 SGLang HTTP 8999，不增加 Wrapper，也不修改引擎启动命令。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: ClusterEngineRuntimeProfile
metadata:
  name: inference-patio-v1
spec:
  containers:
    - name: patio
      image: PATIO_IMAGE
      args: [--host, 0.0.0.0, --port, "9091", --events-config, /etc/patio/events.yaml]
      env:
        - name: INFERENCE_ENGINE
          value: sglang
        - name: INFERENCE_ENGINE_ENDPOINT
          value: http://127.0.0.1:8999
      resources:
        requests: {cpu: "100m", memory: "128Mi"}
      volumeMounts:
        - name: patio-events
          mountPath: /etc/patio
          readOnly: true
  volumes:
    - name: patio-events
      configMap:
        name: patio-events
```

应用 Profile，在已有角色上添加引用，不替换 Pod 模板：

```bash
kubectl create configmap patio-events --from-file=events.yaml --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f inference-patio-v1.yaml
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"add","path":"/spec/roles/0/engineRuntimes","value":[{"profileName":"inference-patio-v1"}]}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

增加容器可能重建 Pod，单副本在模型重新加载期间可能不可用。观察到真正包含 `engine` 和 `patio` 两个容器的 Pod 后，再检查卷和 Patio 日志，并重复 8999 请求。如果角色已有其他 runtime 引用，修改补丁时保留它们。

- `standalonePattern` 下，这个引用注入该角色的单 Pod 实例。
- `leaderWorkerPattern` 下，未指定 `component` 时只注入 Leader；Worker 需要另一个 `component: worker` 引用。
- `customComponentsPattern` 下，未指定 `component` 时注入所有声明的组件；可用组件名缩小范围。
- Profile 中的资源请求也计入 Pod 调度需求；容器和卷名应避免与业务模板、其他 Profile 冲突。

有一条规则可以避免后续踩坑：被引用 Profile 的 `spec` 不可变。需要修改时，发布新名称如 `inference-patio-v2`，逐角色迁移引用，并保留旧 Profile 供回滚。同时需要匹配的 CRD、控制器及 validating webhook；只升级镜像并不能让新字段生效。

## 可选：包装引擎命令

本次演练采用直接 HTTP 接法，因此引擎命令保持不变。只有已验证镜像包含 `/opt/wrapper` 时，才发布含以下 `spec` 补丁的另一个完整 Profile，并在 `single-engine` 的 standalone 角色引用：

```yaml
containerPatches:
  - jsonPatch: {op: add, path: /command/0, value: exec}
  - jsonPatch: {op: add, path: /command/0, value: --}
  - jsonPatch: {op: add, path: /command/0, value: /opt/wrapper}
```

```yaml
engineRuntimes:
  - profileName: inference-wrapper-v1
    targetContainers:
      - name: engine
```

连续向 `/command/0` 前插，后写的元素排在最左，最终为 `[/opt/wrapper, --, exec, <原 command...>]`。Wrapper 必须真实存在于目标容器，可由镜像或初始化容器安装。目标需显式声明 `command`，并用 `args` 重述所需的镜像默认参数。

`targetContainers` 表示允许对指定容器应用补丁，通常要求明确 `component`；`standalonePattern` 的单组件引用有例外。Profile 侧仅允许 `/env`、`/volumeMounts` 和 `/command/0` 的 additive 补丁，角色侧 `extraPatches` 范围更广。完整语法见 [Engine Runtime Profile](/zh-CN/docs/features/engine-runtime)。

## 删除前摘流与排空

安全删除一个正在服务的实例，需要一些 RBG 无法从 Kubernetes 推断出的业务动作：从 Router 或注册中心摘除实例、等待已接收请求完成、必要时持久化业务状态。RBG 提供删除等待门，具体动作由你的环境提供。只有在独立的外部处理程序部署并验证之后，才把下面的角色配置加入 `single-engine.yaml`，并保留现有镜像、模板和 `engineRuntimes`：

```yaml
lifecycle:
  preDelete:
    signalLabels:
      runtime.example.com/drain: pending
```

实例进入删除流程时，控制器会把匹配标签写入 RoleInstance，然后等待。外部处理程序需要：

1. 监听该标签，从 Router 或注册中心摘除实例，停止新请求。
2. 等待已接收请求完成，必要时执行缓存持久化等业务操作。
3. 完成后移除 RoleInstance 上的匹配标签，允许删除继续。

没有处理程序时，标签不会自动完成业务操作，删除可能一直等待。处理程序应独立部署，只授予必要的 RoleInstance 读写权限，并保证重复事件幂等；不要让它随被删除实例一起退出。为排空超时和异常设计告警与人工处置，不能把移除标签当作默认的故障处理。

确认安装版本支持角色级 `lifecycle`。这个钩子与原地更新等待时长、容器 `preStop` 承担的职责不同；具体状态流转可参考[生命周期提案](/zh-CN/proposal/2026/11/11/ri-lifecycle)。

<BestPracticeDiagram kind="deletion" />

图：控制器负责删除等待，外部程序负责摘流与业务排空。匹配标签应保持到处理完成后再移除。这是删除前钩子，不是原地更新的等待计时器。

## 验证注入

```bash
kubectl get clusterengineruntimeprofile inference-patio-v1 -o yaml
kubectl get configmap patio-events -o yaml
kubectl get pod single-engine-inference-0 -o jsonpath='{.spec.containers[*].name}'
kubectl logs single-engine-inference-0 -c patio --tail=100
kubectl get roleinstance single-engine-inference-0 -o yaml
```

检查实际容器、卷、启动命令、补丁 Warning 事件和引擎连接，再重复[单节点健康与聊天请求](./standalone.md)。只有 Patio 能连上引擎、两个容器都健康，注入才算成功；Profile 被引用本身并不是证据。

## 在实例 1 上演练排空

预留合计 8 张 GPU，存储支持两个 Pod 并发挂载。先扩为两个实例，再应用源清单中的生命周期配置，等待两个 Pod 健康。演练中，处理程序需识别 `single-engine-inference-1`，完成摘流、等待已接收请求，再移除信号标签。若之前的演练留下排除序号，先完成该演练的收尾。

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":2}
]'
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

观察到 Pod 1 创建后停止监听，再执行：

```bash
kubectl wait --for=condition=Ready pod/single-engine-inference-0 pod/single-engine-inference-1 --timeout=30m
```

将 `lifecycle` 加到源清单，同时保留 `replicas: 2`、已接受的镜像和 runtime 引用。应用并等待此次配置更新完成：

```bash
kubectl apply -f single-engine.yaml
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine -o yaml
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -w
```

两个实例都健康、测试请求运行时，将数量降为一个：

```bash
kubectl patch rbg single-engine --type=json -p='[
  {"op":"test","path":"/spec/roles/0/name","value":"inference"},
  {"op":"replace","path":"/spec/roles/0/replicas","value":1}
]'
kubectl get roleinstance single-engine-inference-1 -w -o yaml
```

观察 pending 排空标签，与独立处理程序的日志和请求指标对照。在另一个终端检查路由与成员：

```bash
kubectl get endpointslice -l kubernetes.io/service-name=single-engine -o yaml
kubectl get pod single-engine-inference-1 -o yaml
kubectl get events --sort-by=.lastTimestamp
```

被下线实例的端点应在排空完成前停止接收新请求。实例应等待业务排空完成，再释放删除等待，最后 Pod 退出。处理程序动作较快时，watch 可能看不到标签中间态，请查看处理程序日志确认状态转换。最后检查实例 0 就绪，并通过 Service 再发推理请求。

排空阻塞时，先停止新增测试负载，再检查处理程序权限、摘流结果、活跃请求和事件。不要只为强制删除而清除标签。只有处理程序能完成工作后才继续；否则保留健康服务实例，并针对删除阻塞寻求人工处理。

将源清单的副本数恢复为一个。后续需要移除注入时，只删除对应 `engineRuntimes` 引用，在允许中断的窗口应用。旧 Profile 和 ConfigMap 保留到没有运行中或回滚模板引用为止；已有删除正在等待时，不要移除生命周期保护。

延伸阅读：[运行时配置](/zh-CN/docs/features/engine-runtime)、[可运行的 Profile 示例](https://github.com/sgl-project/rbg/tree/main/examples/basic/engine-runtime)、[监控](/zh-CN/docs/features/monitoring)。
