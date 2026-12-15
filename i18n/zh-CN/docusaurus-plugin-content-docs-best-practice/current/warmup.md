---
title: "部署前预热"
---

import BestPracticeDiagram from '@site/src/components/BestPracticeDiagram';

## 前言

当模型权重存放在远端存储时，每个新调度的实例在能够服务之前，可能都要重复一遍同样昂贵的存储读取。`RoleBasedGroupWarmup` 把这部分准备提前到部署之前：它会在指定节点运行一次准备任务，包括镜像预拉取和自定义容器。

同样重要的是预热不会做什么。它只准备文件；引擎仍要把模型加载进 GPU 显存，并完成分布式通信初始化。应把它理解为“把存储读取提前”，而不是“消除模型启动”。

复制之前先确定目标节点。部署前使用 `targetNodes`；已有 RBG 可使用 `targetRoleBasedGroup`，从已调度成员发现节点。两种目标互斥，`targetNodes.nodeNames` 与 `nodeSelector` 也互斥。更重要的是，预热节点必须与业务调度范围一致：如果新实例仍可能被调度到没有预热过的节点，它还是会读取远端存储。

## 复制到版本化的本地路径

下面是完整 Warmup 资源结构。应用前必须替换节点名，并创建同命名空间的 `models-source` PVC（PersistentVolumeClaim，持久卷声明）。PVC 内容假设在 `model-v1/`，存储驱动需支持这些节点同时读取。提前确认节点本地空间和写权限；不要把不可信文件复制到任意主机路径。

```yaml
apiVersion: workloads.x-k8s.io/v1alpha2
kind: RoleBasedGroupWarmup
metadata:
  name: model-v1-warmup
spec:
  policies:
    parallelism: 2
    backoffLimitPerNode: 1
    maxFailedNodes: 0
    globalTimeoutSeconds: 14400
  targetNodes:
    nodeNames: [node-a, node-b]
    imagePreload:
      images: [lmsysorg/sglang:v0.5.9]
    customizedAction:
      completionPolicy: AllSucceeded
      containers:
        - name: copy-model
          image: busybox:1.36
          command: [sh, -c]
          args:
            - |
              set -eu
              test -d /source/model-v1
              mkdir -p /local/model-v1
              cp -a /source/model-v1/. /local/model-v1/
              sync
          resources:
            requests: {cpu: "1", memory: "256Mi"}
            limits: {memory: "1Gi"}
          volumeMounts:
            - {name: source, mountPath: /source, readOnly: true}
            - {name: local, mountPath: /local}
      volumes:
        - name: source
          persistentVolumeClaim: {claimName: models-source}
        - name: local
          hostPath: {path: /var/lib/rbg-models, type: DirectoryOrCreate}
```

目录名本身承载版本语义。`model-v1` 应对应固定的模型版本；在源目录准备文件大小和校验和清单，复制后逐项校验。只跑完 `cp` 并不代表引擎之后读到的是完整模型。示例脚本只复制并落盘，不做校验、断点续传或原子发布；生产脚本应处理重试残留，并在校验成功后才发布可用目录。需要污点容忍时，在 `spec.tolerations` 中添加与业务节点相符的配置。

引擎 Pod 的相关节选：

```yaml
containers:
  - name: engine
    args: [--model-path, /models/model-v1, --host, 0.0.0.0, --port, "8000"]
    volumeMounts:
      - {name: model-cache, mountPath: /models, readOnly: true}
volumes:
  - name: model-cache
    hostPath: {path: /var/lib/rbg-models, type: Directory}
```

这段省略镜像、`command`、设备资源和探针；真实清单中的 `args` 需包含所用引擎的完整启动参数。挂载的主机路径和版本目录必须与预热一致，调度也必须限制在准备成功的节点上，否则引擎会以本地路径缺失或过期的方式启动。

<BestPracticeDiagram kind="warmup" />

图：节点准备与引擎启动是两个阶段。每个目标节点需要独立的已校验副本，调度位置和路径必须匹配。预热将存储读取提前，不免除模型加载与通信初始化；页缓存能否复用取决于缓存是否仍保留及内存压力。

## 明确失败和时间预算

- `parallelism: 2` 同时处理两个节点，按存储吞吐和节点 I/O（输入输出）能力调整。
- `backoffLimitPerNode: 1` 限制每节点重试；`maxFailedNodes: 0` 不容忍永久失败节点。
- 未设置 `maxFailedNodes` 时，即使部分节点失败，总任务也可能标记 `Completed`。因此必须检查逐节点结果，不能只相信总 phase。
- `globalTimeoutSeconds: 14400` 是四小时的示例总预算，从对象创建计时，包括等待目标就绪；应按实际复制量和吞吐设置。
- 私有镜像需在相应动作中配置拉取 Secret。预拉取和自定义动作合并在同节点的预热 Pod 中，所有自定义容器需要成功结束。

## 验证后再部署

```bash
kubectl apply -f model-v1-warmup.yaml
kubectl get rolebasedgroupwarmup model-v1-warmup -o yaml
kubectl get pods -o wide
```

核对 `status.desired`、`succeeded`、`failed`、`customizedActionResults` 及节点上的文件校验结果。查看实际生成的预热 Pod 日志，而不只是 Warmup 对象本身。引擎启动后，确认调度位置和本地读取，再比较冷启动与预热后的加载耗时，判断这次预热是否达到目的。

保留失败日志和结果供诊断。可按需要设置 `ttlSecondsAfterFinished` 清理对象及其受控 Pod；主机模型缓存的容量、版本淘汰和权限仍需单独管理。

延伸阅读：[Warmup API](/zh-CN/docs/reference/api)、[原地调度与节点缓存](./inplace-update.md)、[上游部署实践](https://github.com/sgl-project/rbg/blob/main/doc/best-practice/zh/01-deploy-inference-service.md)。
