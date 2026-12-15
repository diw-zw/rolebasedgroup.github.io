---
title: "单实例部署"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

本章从一个最小的可用部署开始：在单台节点上，用一个 SGLang 引擎对外服务 DeepSeek V4.1 Flash。引擎占一个 Pod；因为模型以张量并行度（TP）4 运行，这个 Pod 会向 Kubernetes 申请 4 张 GPU。

动手改清单之前，值得先停下来确认**实例**这个词。在 RBG 里，实例指一个完整、自洽的推理引擎——它既不是一张 GPU，也不是一个容器。本章里，一个实例恰好只包含一个 Pod。以后如果你把 `replicas` 从 1 改成 2，Kubernetes 不会给现有引擎增加 GPU，而是另起一个独立的引擎，再占用 4 张 GPU。这个区别可以解释本章和后面多机章节里大部分的资源计算。

## 准备工作

清单本身不会创建 GPU、权重或可用的引擎镜像，这些都需要提前准备好：

- 按[安装 RBG](/zh-CN/docs/install)完成安装，并确认 RBG controller 正常运行。
- 准备一台至少有 4 张可用 NVIDIA GPU 的节点，并安装 GPU 设备插件。
- 在业务命名空间创建名为 `model-demo-fluid` 的持久卷声明（PVC）。挂载后，权重应位于 `/mnt/readonly/deepseek-ai-deepseek-v4.1-flash/main`。
- 选择支持 DeepSeek V4.1 Flash 和目标权重精度的 GPU 版 SGLang 镜像。

清单里的 `SGLANG_GPU_IMAGE` 只是占位符，不是 Kubernetes 能拉取的镜像地址。如果你准备的模型 PVC 名称不同，也要一并替换 `claimName`。

容量也要在第一次 `apply` 之前确认。节点的 GPU 显存既要放得下权重，也要够 SGLang 在服务期间做运行时分配；CPU 和节点内存同样要留给引擎。Pod 启动后又在加载模型时退出，通常说明容量或兼容性不满足，而不是 RBG 配错了。先把这些输入核对清楚，可以省掉后面一段很困惑的排障。

## 角色、Pod 与请求入口

这份清单做三件事。读它的时候，最好把这三层分开看：

1. `RoleBasedGroup` 定义 `inference` 角色：实例使用哪个 Pod 模板、有几个实例、角色拥有哪些端口。
2. Pod 模板定义一个引擎：镜像、启动参数、GPU、健康检查和模型存储。
3. 普通 Kubernetes `Service` 给客户端一个稳定的 8999 端口地址。RBG 还会创建用于内部发现的 Headless Service，因此客户端流量和内部发现不会共用一个 Service。

<BestPracticeDiagram kind="standalone" />

图：一个实例包含一个 Pod，使用 4 张 GPU 和 TP4。实线表示资源管理层级，虚线表示访问 8999 端口的请求路径。内部发现使用的 Headless Service 与客户端访问的普通 ClusterIP Service 分开配置。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroup
metadata:
  name: single-engine
spec:
  roles:
    - name: inference
      replicas: 1
      servicePorts:
        - name: http
          port: 8999
          targetPort: 8999
      standalonePattern:
        template:
          spec:
            containers:
              - name: engine
                image: SGLANG_GPU_IMAGE
                command: [python3, -m, sglang.launch_server]
                args:
                  - --model-path=/mnt/readonly/deepseek-ai-deepseek-v4.1-flash/main
                  - --served-model-name=deepseek-v4.1-flash
                  - --host=0.0.0.0
                  - --port=8999
                  - --tp-size=4
                  - --trust-remote-code
                ports:
                  - name: http
                    containerPort: 8999
                resources:
                  requests:
                    nvidia.com/gpu: "4"
                  limits:
                    nvidia.com/gpu: "4"
                startupProbe:
                  httpGet: {path: /health, port: http}
                  periodSeconds: 10
                  failureThreshold: 180
                readinessProbe:
                  httpGet: {path: /health, port: http}
                  periodSeconds: 10
                volumeMounts:
                  - name: models
                    mountPath: /mnt/readonly
                    readOnly: true
                  - name: dshm
                    mountPath: /dev/shm
            volumes:
              - name: models
                persistentVolumeClaim:
                  claimName: model-demo-fluid
              - name: dshm
                emptyDir:
                  medium: Memory
                  sizeLimit: 64Gi
---
apiVersion: v1
kind: Service
metadata:
  name: single-engine
spec:
  selector:
    rbg.workloads.x-k8s.io/group-name: single-engine
    rbg.workloads.x-k8s.io/role-name: inference
  ports:
    - name: http
      port: 8999
      targetPort: http
```

### 副本与实例数量

`replicas: 1` 创建一个实例；`standalonePattern` 让这个实例只包含一个 Pod。Pod 通过 `nvidia.com/gpu` 申请 4 张 GPU，与 `--tp-size=4` 对应，所以资源计算是：

```text
1 个实例 × 每实例 1 个 Pod × 4 张 GPU = 4 张 GPU
```

如果之后把 `replicas` 设为 2，就是两个引擎各占 4 张 GPU，总共 8 张。`--served-model-name` 和 RBG 资源名没有关系：它决定的是客户端请求里必须填的模型名，这里是 `deepseek-v4.1-flash`。

### 请求路径

`servicePorts` 声明角色管理的端口。普通 Service 在 8999 端口接收客户端请求，再转发到引擎的 HTTP 端口。RBG 会自动创建 `s-single-engine-inference` 这个 Headless Service；内部组件可以用它发现角色地址，而不必依赖客户端入口的 Service。

### 启动与就绪判定

SGLang 读取权重、初始化四卡执行组可能需要几分钟。启动探针每 10 秒访问一次 `/health`，总共留出约 30 分钟。这个 30 分钟是示例预算，不是推荐值——请按你自己的实测启动时间加安全余量来调整。

就绪探针同样访问 `/health`，但回答的是另一个问题。Pod 显示 `Running` 只说明引擎进程启动了；就绪探针成功之前，普通 Service 不会把客户端流量路由过来。这就是为什么 `kubectl get pods` 里 Pod 已经是绿色，Service 却可能仍显示没有端点。

### 存储与安全边界

模型卷以只读方式挂载。`/dev/shm` 使用内存存储，上限 64Gi；规划节点内存时要把它算进去，并按引擎实际需求调整。`--trust-remote-code` 允许模型附带的代码在引擎里执行，因此只应搭配你信任来源的权重和模型代码。

## 实例身份模式

RBG 默认使用 Stateful 模式，实例会保留稳定名字，例如 `single-engine-inference-0`。稳定序号让我们可以针对某一个引擎查看日志、摘流量或按计划替换。Stateless 模式则把实例当作可互换的副本，不保留数字身份。

第一次部署可以保留默认值。身份模式会影响后续运维章节定位实例的方式，切换它属于部署设计变更，不是日常扩缩容操作。角色级配置如下：

```yaml
annotations:
  rbg.workloads.x-k8s.io/role-instance-pattern: Stateful
```

稳定身份管理的是名称和替换顺序，不是业务数据。需要在实例替换后保留的模型文件或其他数据，仍要单独配置存储。

## 验证部署

将完整清单保存为 `single-engine.yaml`，在测试命名空间中应用。下面的命令先从上到下检查对象层级，再进入实际引擎内部：

```bash
kubectl apply -f single-engine.yaml
kubectl get rbg single-engine
kubectl get roleinstanceset single-engine-inference
kubectl get roleinstance -l rbg.workloads.x-k8s.io/group-name=single-engine
kubectl get pods -l rbg.workloads.x-k8s.io/group-name=single-engine -o wide
kubectl logs single-engine-inference-0 -c engine --tail=100
kubectl port-forward service/single-engine 8999:8999
```

保持 `port-forward` 运行，另开一个终端，用 `--served-model-name` 配置的模型名检查健康状态和推理：

```bash
curl -fsS http://127.0.0.1:8999/health
curl -fsS http://127.0.0.1:8999/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"deepseek-v4.1-flash","messages":[{"role":"user","content":"请用一句话介绍 Kubernetes。"}],"max_tokens":256,"temperature":0}'
```

确认 Pod 确实分到 4 张 GPU，并从日志里确认引擎初始化了 TP4。如果 Service 没有就绪端点，先不要急着改 RBG 字段，按下面的顺序从引擎本身查起：

1. 用 `kubectl logs single-engine-inference-0 -c engine` 查看权重加载、模型或 GPU 相关错误。
2. 确认镜像支持该模型、所选精度和四卡执行。
3. 查看启动与就绪探针的事件及失败次数。
4. 确认目标节点上的 GPU 和内存分配。
5. 核对 Service selector 与 RBG group、role 标签是否匹配。

延伸阅读：[实例模型](/zh-CN/docs/features/instance)、[单机 SGLang](/zh-CN/docs/examples/single-node/sglang-single)、[单机 vLLM](/zh-CN/docs/examples/single-node/vllm-single)。
